use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use walkdir::WalkDir;

use crate::commands::vectorstore;
use crate::panic_guard::run_guarded_async;

const DEFAULT_RESULTS: usize = 20;
const MAX_RESULTS: usize = 50;
const RRF_K: f64 = 60.0;
const SNIPPET_CONTEXT: usize = 80;
/// Cap on keyword candidates sent to JEV per query: serial self-hosted
/// evidence servers cost ~170ms/request, so scoring stays inside the SAG2
/// seed budget instead of fanning out over the full candidate list.
const MAX_JEV_SCORED: usize = 10;
const SEARCH_EMBEDDING_TIMEOUT_SECS: u64 = 8;
const MAX_SEARCH_FILES: usize = 10_000;
const MIN_GRAPH_RESULT_RATIO: f64 = 0.15;
const MAX_GRAPH_RESULT_RATIO: f64 = 0.30;
const MAX_GRAPH_SEEDS: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchImageRef {
    pub url: String,
    pub alt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchResult {
    pub path: String,
    pub title: String,
    pub snippet: String,
    pub title_match: bool,
    pub score: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vector_score: Option<f32>,
    pub images: Vec<SearchImageRef>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub graph_related_to: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSearchResponse {
    pub mode: String,
    pub results: Vec<ProjectSearchResult>,
    pub token_hits: usize,
    pub vector_hits: usize,
    pub graph_hits: usize,
}

#[derive(Debug, Clone)]
struct GraphPage {
    path: String,
    title: String,
    content: String,
    links: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLinkEntry {
    pub title: String,
    pub path: Option<String>,
    pub snippet: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLinksResponse {
    pub outgoing: Vec<PageLinkEntry>,
    pub backlinks: Vec<PageLinkEntry>,
    pub missing: Vec<PageLinkEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchEmbeddingConfig {
    pub enabled: bool,
    pub endpoint: String,
    pub api_key: String,
    pub model: String,
    pub output_dimensionality: Option<f64>,
    /// Extra HTTP headers to send with every embedding request, e.g.
    /// `X-Model-Provider-Id: siliconflow` for the mify gateway.
    /// Reserved names (Authorization, Content-Type, Host,
    /// Content-Length, x-goog-api-key) are skipped — they're managed
    /// by the client.
    #[serde(default)]
    pub extra_headers: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub max_chunk_chars: Option<usize>,
    #[serde(default)]
    pub overlap_chunk_chars: Option<usize>,
    #[serde(default)]
    pub batch_size: Option<usize>,
    #[serde(default)]
    pub request_timeout_secs: Option<u64>,
}

pub(crate) fn embedding_batch_size(cfg: &SearchEmbeddingConfig) -> usize {
    let default = if is_local_or_private_http_endpoint(&cfg.endpoint) {
        8
    } else {
        64
    };
    cfg.batch_size.unwrap_or(default).clamp(1, 64)
}

pub(crate) fn embedding_request_timeout_secs(cfg: &SearchEmbeddingConfig) -> u64 {
    let default = if is_local_or_private_http_endpoint(&cfg.endpoint) {
        60
    } else {
        SEARCH_EMBEDDING_TIMEOUT_SECS
    };
    cfg.request_timeout_secs.unwrap_or(default).clamp(1, 300)
}

#[tauri::command]
pub async fn search_project(
    project_path: String,
    query: String,
    top_k: Option<usize>,
    include_content: Option<bool>,
    query_embedding: Option<Vec<f32>>,
    embedding_config: Option<SearchEmbeddingConfig>,
    jev_config: Option<crate::commands::jev::JevConfig>,
) -> Result<ProjectSearchResponse, String> {
    run_guarded_async("search_project", async move {
        let query_embedding =
            resolve_query_embedding(&query, query_embedding, embedding_config).await?;
        search_project_inner(
            project_path,
            query,
            top_k.unwrap_or(DEFAULT_RESULTS),
            include_content.unwrap_or(false),
            query_embedding,
            jev_config,
        )
        .await
    })
        .await
}

#[tauri::command]
pub async fn embedding_fetch(
    text: String,
    cfg: SearchEmbeddingConfig,
    max_retries: Option<usize>,
) -> Result<Vec<f32>, String> {
    run_guarded_async("embedding_fetch", async move {
        fetch_embedding_with_retry(&text, &cfg, max_retries.unwrap_or(3)).await
    })
        .await
}

#[tauri::command]
pub async fn embedding_fetch_batch(
    texts: Vec<String>,
    cfg: SearchEmbeddingConfig,
) -> Result<Vec<Vec<f32>>, String> {
    run_guarded_async("embedding_fetch_batch", async move {
        fetch_embedding_batch(&texts, &cfg).await
    })
        .await
}

#[tauri::command]
pub async fn get_page_links(
    project_path: String,
    file_path: String,
) -> Result<PageLinksResponse, String> {
    tokio::task::spawn_blocking(move || get_page_links_inner(&project_path, &file_path))
        .await
        .map_err(|err| format!("page links worker failed: {err}"))?
}

/// Build link relationships from Markdown source rather than the UI's lazy
/// file tree. Canonical paths enforce the project/wiki boundary, while the
/// returned paths stay project-relative so all desktop platforms share one
/// wire format and Windows separators never leak into frontend routing.
fn get_page_links_inner(project_path: &str, file_path: &str) -> Result<PageLinksResponse, String> {
    let project = fs::canonicalize(project_path)
        .map_err(|err| format!("Failed to resolve project path: {err}"))?;
    let file =
        fs::canonicalize(file_path).map_err(|err| format!("Failed to resolve page path: {err}"))?;
    let wiki_root = project.join("wiki");
    if !file.starts_with(&wiki_root)
        || !file.is_file()
        || file.extension().and_then(|value| value.to_str()) != Some("md")
    {
        return Err("Page links target must be an existing Markdown file under wiki/".to_string());
    }

    let mut pages = BTreeMap::<String, GraphPage>::new();
    let canonical_project = project.to_string_lossy();
    for entry in WalkDir::new(&wiki_root).into_iter().filter_map(Result::ok) {
        if pages.len() >= MAX_SEARCH_FILES
            || !entry.file_type().is_file()
            || entry.path().extension().and_then(|value| value.to_str()) != Some("md")
        {
            continue;
        }
        let Ok(content) = fs::read_to_string(entry.path()) else {
            continue;
        };
        let path = relative_to_project(&canonical_project, entry.path());
        let title = extract_title(
            &content,
            entry
                .path()
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or_default(),
        );
        pages.insert(
            normalize_path(&path),
            GraphPage {
                path,
                title,
                links: extract_graph_links(&content),
                content,
            },
        );
    }

    let current_path = normalize_path(&relative_to_project(&canonical_project, &file));
    let current = pages
        .get(&current_path)
        .ok_or_else(|| "Page is not available in the current wiki index".to_string())?;
    let mut outgoing = Vec::new();
    let mut missing = Vec::new();
    for link in &current.links {
        if let Some(target_path) = resolve_reader_wikilink(&pages, link) {
            if target_path.as_str() == current_path {
                continue;
            }
            if let Some(target) = pages.get(target_path) {
                outgoing.push(PageLinkEntry {
                    title: target.title.clone(),
                    path: Some(target.path.clone()),
                    snippet: None,
                });
            }
        } else {
            missing.push(PageLinkEntry {
                title: link.clone(),
                path: None,
                snippet: None,
            });
        }
    }

    let mut backlinks = Vec::new();
    for (path, page) in &pages {
        if path == &current_path {
            continue;
        }
        let links_here = page.links.iter().any(|link| {
            resolve_reader_wikilink(&pages, link)
                .is_some_and(|target| target.as_str() == current_path)
        });
        if links_here {
            backlinks.push(PageLinkEntry {
                title: page.title.clone(),
                path: Some(page.path.clone()),
                snippet: Some(build_snippet(&page.content, &current.title)),
            });
        }
    }

    outgoing.sort_by(|a, b| a.title.cmp(&b.title));
    outgoing.dedup_by(|a, b| a.path == b.path);
    backlinks.sort_by(|a, b| a.title.cmp(&b.title));
    missing.sort_by(|a, b| a.title.cmp(&b.title));
    missing.dedup_by(|a, b| a.title == b.title);
    Ok(PageLinksResponse {
        outgoing,
        backlinks,
        missing,
    })
}

/// Mirror `resolveRelatedSlug` in the frontend reader. Path-shaped links must
/// match their project-relative path exactly; bare links resolve by exact
/// filename after adding `.md`. Deliberately avoid title and fuzzy aliases so
/// the links panel never claims a target that the rendered page cannot open.
fn resolve_reader_wikilink<'a>(
    pages: &'a BTreeMap<String, GraphPage>,
    link: &str,
) -> Option<&'a String> {
    let raw = link.split(['|', '#']).next()?.trim().replace('\\', "/");
    let link = raw.strip_prefix("./").unwrap_or(&raw);
    if link.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return None;
    }
    let filename = if link.ends_with(".md") {
        link.to_string()
    } else {
        format!("{link}.md")
    };
    if link.contains('/') {
        let path = if filename.starts_with("wiki/") {
            filename
        } else {
            format!("wiki/{filename}")
        };
        return pages.get_key_value(&path).map(|(path, _)| path);
    }
    pages.keys().find(|path| {
        std::path::Path::new(path.as_str())
            .file_name()
            .is_some_and(|name| name == filename.as_str())
    })
}

pub async fn resolve_query_embedding(
    query: &str,
    explicit_embedding: Option<Vec<f32>>,
    embedding_config: Option<SearchEmbeddingConfig>,
) -> Result<Option<Vec<f32>>, String> {
    if let Some(embedding) = explicit_embedding {
        return validate_query_embedding(embedding).map(Some);
    }
    let Some(cfg) = embedding_config else {
        return Ok(None);
    };
    if !cfg.enabled || cfg.endpoint.trim().is_empty() || cfg.model.trim().is_empty() {
        return Ok(None);
    }
    match fetch_embedding_with_retry(query, &cfg, 0).await {
        Ok(embedding) => validate_query_embedding(embedding).map(Some),
        Err(err) => {
            eprintln!("[Search] embedding disabled for this request: {err}");
            Ok(None)
        }
    }
}

fn validate_query_embedding(embedding: Vec<f32>) -> Result<Vec<f32>, String> {
    if embedding.is_empty() {
        return Err("queryEmbedding must not be empty".to_string());
    }
    if embedding.iter().any(|v| !v.is_finite()) {
        return Err("queryEmbedding must contain only finite numbers".to_string());
    }
    Ok(embedding)
}

pub async fn search_project_inner(
    project_path: String,
    query: String,
    top_k: usize,
    include_content: bool,
    query_embedding: Option<Vec<f32>>,
    jev_config: Option<crate::commands::jev::JevConfig>,
) -> Result<ProjectSearchResponse, String> {
    if query.trim().is_empty() {
        return Err("query is required".to_string());
    }
    let limit = top_k.clamp(1, MAX_RESULTS);
    let query_phrase = trim_query_punctuation(&query.to_lowercase());
    let mut results = Vec::new();
    let mut page_paths_by_vector_id = BTreeMap::new();
    let mut legacy_stem_candidates = BTreeMap::<String, Vec<String>>::new();
    let mut graph_pages = BTreeMap::new();

    let wiki_root = Path::new(&project_path).join("wiki");
    let mut scan_truncated = false;
    if wiki_root.exists() {
        let mut searched_files = 0usize;
        for entry in WalkDir::new(&wiki_root).into_iter().filter_map(Result::ok) {
            if !entry.file_type().is_file()
                || !entry
                    .path()
                    .extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            {
                continue;
            }
            searched_files += 1;
            if searched_files > MAX_SEARCH_FILES {
                scan_truncated = true;
                eprintln!(
                    "[Search] stopped scanning wiki after {MAX_SEARCH_FILES} markdown files in {project_path}"
                );
                break;
            }
            let content = match fs::read_to_string(entry.path()) {
                Ok(content) => content,
                Err(_) => continue,
            };
            let relative_path = relative_to_project(&project_path, entry.path());
            if let Some(vector_id) = vector_page_id(&relative_path) {
                page_paths_by_vector_id.insert(vector_id, relative_path.clone());
            }
            if let Some(stem) = entry.path().file_stem().and_then(|s| s.to_str()) {
                legacy_stem_candidates
                    .entry(stem.to_string())
                    .or_default()
                    .push(relative_path.clone());
            }
            let title = extract_title(
                &content,
                entry
                    .path()
                    .file_name()
                    .and_then(|value| value.to_str())
                    .unwrap_or_default(),
            );
            graph_pages.insert(
                normalize_path(&relative_path),
                GraphPage {
                    path: relative_path,
                    title,
                    links: extract_graph_links(&content),
                    content,
                },
            );
        }
    }

    // Keyword arm: BM25 over the per-project FTS5 index (jieba-segmented),
    // kept fresh from the scan above. On any index failure the arm is simply
    // empty and vector/graph search proceeds without keyword ranks.
    if !graph_pages.is_empty() {
        results = fts_keyword_results(
            &project_path,
            &graph_pages,
            &query,
            &query_phrase,
            include_content,
            scan_truncated,
        );
    }
    let legacy_page_paths = legacy_stem_candidates
        .into_iter()
        .filter_map(|(stem, paths)| (paths.len() == 1).then(|| (stem, paths[0].clone())))
        .collect::<BTreeMap<_, _>>();

    let mut token_sorted = (0..results.len()).collect::<Vec<_>>();
    token_sorted.sort_by(|a, b| {
        results[*b]
            .score
            .partial_cmp(&results[*a].score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| results[*a].path.cmp(&results[*b].path))
    });
    let mut token_rank = BTreeMap::new();
    for (idx, result_idx) in token_sorted.iter().enumerate() {
        let result = &results[*result_idx];
        token_rank.insert(normalize_path(&result.path), idx + 1);
    }

    let mut vector_rank: BTreeMap<String, usize> = BTreeMap::new();
    let mut vector_score: BTreeMap<String, f32> = BTreeMap::new();
    let mut vector_hits = 0;
    if let Some(embedding) = query_embedding {
        if !embedding.is_empty() {
            match search_by_embedding(&project_path, embedding, MAX_RESULTS).await {
                Ok(vector_results) => {
                    vector_hits = vector_results.len();
                    for (idx, vr) in vector_results.iter().enumerate() {
                        vector_rank.insert(vr.id.clone(), idx + 1);
                        vector_score.insert(vr.id.clone(), vr.score);
                    }
                    materialize_vector_only_results(
                        &vector_results,
                        &page_paths_by_vector_id,
                        &legacy_page_paths,
                        &project_path,
                        &mut results,
                        include_content,
                    );
                }
                Err(err) => {
                    eprintln!(
                        "[Search] vector search failed; falling back to keyword results: {err}"
                    );
                }
            }
        }
    }

    // Evidence arm (P1): JEV noul scoring over the top keyword candidates.
    // Serial self-hosted deployments are slow per request, so only the top
    // MAX_JEV_SCORED candidates go to the model (SAG2 seed budget). Failure
    // or missing config leaves this arm absent and ordering untouched.
    let jev_rank: Option<BTreeMap<String, usize>> = match jev_config.as_ref() {
        Some(cfg) if cfg.is_usable() && !results.is_empty() && !crate::commands::jev::arm_suspended(cfg) => {
            let candidates: Vec<&ProjectSearchResult> =
                results.iter().take(MAX_JEV_SCORED).collect();
            let mut texts = Vec::with_capacity(candidates.len());
            for result in &candidates {
                let path = Path::new(&project_path).join(&result.path);
                texts.push(fs::read_to_string(&path).unwrap_or_default());
            }
            let scores = crate::commands::jev::score_candidates(cfg, &query, &texts).await;
            scores.map(|scores| {
                let mut order: Vec<(f32, &str)> = scores
                    .iter()
                    .rev()
                    .zip(candidates.iter().rev())
                    .map(|(score, result)| (*score, result.path.as_str()))
                    .collect();
                // descending by score, path tiebreak for determinism
                order.sort_by(|a, b| {
                    b.0.partial_cmp(&a.0)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| a.1.cmp(b.1))
                });
                order
                    .iter()
                    .filter(|(score, _)| *score > 0.0)
                    .enumerate()
                    .map(|(idx, (_, path))| (normalize_path(path), idx + 1))
                    .collect()
            })
        }
        _ => None,
    };

    if vector_hits > 0 || jev_rank.is_some() {
        apply_rrf_scores(
            &mut results,
            &token_rank,
            &vector_rank,
            &vector_score,
            &legacy_page_paths,
            jev_rank.as_ref(),
            &query_phrase,
        );
    }

    results.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.path.cmp(&b.path))
    });
    let graph_hits = blend_graph_results(
        &mut results,
        &graph_pages,
        limit,
        vector_hits,
        include_content,
    );

    Ok(ProjectSearchResponse {
        mode: search_mode(token_rank.is_empty(), vector_hits, graph_hits).to_string(),
        token_hits: token_rank.len(),
        vector_hits,
        graph_hits,
        results,
    })
}

/// Keyword arm via the per-project FTS5 BM25 index. The caller's graph scan
/// already holds every page's content, so sync, snippet, and title all reuse
/// it — no second file read. Exact filename matches keep their historical
/// first-place semantics on top of BM25 ordering.
fn fts_keyword_results(
    project_path: &str,
    pages: &BTreeMap<String, GraphPage>,
    query: &str,
    query_phrase: &str,
    include_content: bool,
    scan_truncated: bool,
) -> Vec<ProjectSearchResult> {
    let docs: Vec<crate::commands::fts_index::FtsDoc> = pages
        .values()
        .map(|page| crate::commands::fts_index::FtsDoc {
            path: &page.path,
            title: &page.title,
            content: &page.content,
        })
        .collect();
    let conn = match crate::commands::fts_index::open(project_path) {
        Ok(conn) => conn,
        Err(err) => {
            eprintln!("[Search] FTS index unavailable, keyword arm degraded: {err}");
            return Vec::new();
        }
    };
    if let Err(err) = crate::commands::fts_index::sync(&conn, &docs, !scan_truncated) {
        eprintln!("[Search] FTS sync failed, keyword arm degraded: {err}");
        return Vec::new();
    }
    let hits = crate::commands::fts_index::search(&conn, query, MAX_RESULTS);
    // Snippet anchor: the old scanner aimed the snippet at the query phrase
    // when it appeared verbatim, otherwise at the first query token actually
    // present in the page. Rebuild that anchor list from the segmented query
    // terms so snippets stay relevant when the raw query never matches.
    let content_lower_first = |tokens: &[String], content: &str| {
        let content = content.to_lowercase();
        tokens
            .iter()
            .find(|token| content.contains(token.as_str()))
            .cloned()
    };
    let tokens = crate::commands::fts_index::query_tokens(query);
    let anchor = |content: &str| -> String {
        if !query_phrase.is_empty() && content.to_lowercase().contains(query_phrase) {
            query_phrase.to_string()
        } else if let Some(token) = content_lower_first(&tokens, content) {
            token
        } else {
            query.to_string()
        }
    };

    let mut results: Vec<ProjectSearchResult> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for page in pages
        .values()
        .filter(|page| !query_phrase.is_empty() && file_stem(&page.path) == query_phrase)
    {
        seen.insert(page.path.clone());
        results.push(keyword_result_from_page(
            page,
            &anchor(&page.content),
            1e18,
            true,
            include_content,
        ));
    }
    for hit in hits {
        if !seen.insert(hit.path.clone()) {
            continue;
        }
        let Some(page) = pages.get(&hit.path) else {
            continue;
        };
        results.push(keyword_result_from_page(
            page,
            &anchor(&page.content),
            hit.score,
            hit.title_match,
            include_content,
        ));
    }
    results
}

fn keyword_result_from_page(
    page: &GraphPage,
    snippet_anchor: &str,
    score: f64,
    title_match: bool,
    include_content: bool,
) -> ProjectSearchResult {
    ProjectSearchResult {
        path: page.path.clone(),
        title: page.title.clone(),
        snippet: build_snippet(&page.content, snippet_anchor),
        title_match,
        score,
        vector_score: None,
        images: extract_image_refs(&page.content),
        content: include_content.then(|| page.content.clone()),
        graph_related_to: Vec::new(),
    }
}

fn apply_rrf_scores(
    results: &mut [ProjectSearchResult],
    token_rank: &BTreeMap<String, usize>,
    vector_rank: &BTreeMap<String, usize>,
    vector_score: &BTreeMap<String, f32>,
    legacy_page_paths: &BTreeMap<String, String>,
    jev_rank: Option<&BTreeMap<String, usize>>,
    query_phrase: &str,
) {
    for result in results {
        let normalized = normalize_path(&result.path);
        let token = token_rank.get(&normalized).copied();
        let vector_id = vector_page_id(&result.path).unwrap_or_else(|| file_stem(&result.path));
        let legacy_stem = file_stem(&result.path);
        let legacy_matches_page = legacy_page_paths
            .get(&legacy_stem)
            .is_some_and(|path| normalize_path(path) == normalize_path(&result.path));
        let vector = vector_rank
            .get(&vector_id)
            .or_else(|| {
                legacy_matches_page
                    .then(|| vector_rank.get(&legacy_stem))
                    .flatten()
            })
            .copied();
        // An exact filename query is the strongest lexical signal there is;
        // keep it first regardless of fusion math (historical semantics).
        if !query_phrase.is_empty() && legacy_stem == query_phrase {
            result.score = f64::MAX;
            continue;
        }
        let mut rrf = 0.0;
        if let Some(rank) = token {
            rrf += 1.0 / (RRF_K + rank as f64);
        }
        if let Some(rank) = vector {
            rrf += 1.0 / (RRF_K + rank as f64);
        }
        if let Some(rank) = jev_rank.and_then(|ranks| ranks.get(&normalized).copied()) {
            rrf += 1.0 / (RRF_K + rank as f64);
        }
        if let Some(score) = vector_score
            .get(&vector_id)
            .or_else(|| {
                legacy_matches_page
                    .then(|| vector_score.get(&legacy_stem))
                    .flatten()
            })
            .copied()
        {
            result.vector_score = Some(score);
        }
        result.score = rrf;
    }
}

/// Reserve 15-30% of the final window for one-hop graph expansion. A full
/// vector window leaves the minimum graph share; sparse vector retrieval moves
/// progressively toward the maximum. Missing graph candidates automatically
/// return their slots to keyword/vector results.
fn graph_result_quota(limit: usize, vector_hits: usize) -> usize {
    if limit < 2 {
        return 0;
    }
    let vector_coverage = vector_hits.min(limit) as f64 / limit as f64;
    let ratio = MAX_GRAPH_RESULT_RATIO
        - (MAX_GRAPH_RESULT_RATIO - MIN_GRAPH_RESULT_RATIO) * vector_coverage;
    ((limit as f64 * ratio).ceil() as usize).clamp(1, limit - 1)
}

fn blend_graph_results(
    ranked_results: &mut Vec<ProjectSearchResult>,
    pages: &BTreeMap<String, GraphPage>,
    limit: usize,
    vector_hits: usize,
    include_content: bool,
) -> usize {
    if ranked_results.is_empty() || pages.is_empty() {
        ranked_results.truncate(limit);
        return 0;
    }

    // Keep path, stem and title lookups separate so an ambiguous stem cannot
    // fall through to an unrelated title or depend on directory order.
    let mut exact = BTreeMap::new();
    let mut aliases = [BTreeMap::new(), BTreeMap::new(), BTreeMap::new()];
    for (path, page) in pages {
        let stem = file_stem(&page.path);
        let relative = page.path.strip_prefix("wiki/").unwrap_or(&page.path);
        exact.insert(relative.strip_suffix(".md").unwrap_or(relative), path);
        for (tier, alias) in [page.path.as_str(), stem.as_str(), page.title.as_str()]
            .into_iter()
            .enumerate()
        {
            let key = normalize_graph_alias(alias);
            if key.is_empty() {
                continue;
            }
            aliases[tier]
                .entry(key)
                .and_modify(|target: &mut Option<&String>| *target = None)
                .or_insert(Some(path));
        }
    }

    let mut adjacency = BTreeMap::<String, BTreeSet<String>>::new();
    for (source, page) in pages {
        for link in &page.links {
            let raw = link.split(['|', '#']).next().unwrap_or_default().trim().replace('\\', "/");
            let raw = raw.strip_prefix("./").unwrap_or(&raw);
            let raw = raw.strip_prefix("wiki/").unwrap_or(raw);
            let raw = raw.strip_suffix(".md").unwrap_or(raw);
            let Some(target) = exact.get(raw).copied().or_else(|| {
                let key = normalize_graph_alias(link);
                aliases.iter().find_map(|tier| tier.get(&key)).copied().flatten()
            }) else {
                continue;
            };
            if source == target {
                continue;
            }
            adjacency
                .entry(source.clone())
                .or_default()
                .insert(target.clone());
            adjacency
                .entry(target.clone())
                .or_default()
                .insert(source.clone());
        }
    }

    let seed_paths: Vec<String> = ranked_results
        .iter()
        .take(MAX_GRAPH_SEEDS)
        .map(|result| normalize_path(&result.path))
        .collect();
    let seed_set: BTreeSet<String> = seed_paths.iter().cloned().collect();
    let mut candidate_scores = BTreeMap::<String, f64>::new();
    let mut candidate_seeds = BTreeMap::<String, BTreeSet<String>>::new();
    for (rank, seed) in seed_paths.iter().enumerate() {
        let Some(neighbors) = adjacency.get(seed) else {
            continue;
        };
        for neighbor in neighbors {
            if seed_set.contains(neighbor) {
                continue;
            }
            *candidate_scores.entry(neighbor.clone()).or_default() += 1.0 / (rank + 1) as f64;
            if let Some(seed_page) = pages.get(seed) {
                candidate_seeds
                    .entry(neighbor.clone())
                    .or_default()
                    .insert(seed_page.title.clone());
            }
        }
    }

    let mut candidates: Vec<(String, f64)> = candidate_scores.into_iter().collect();
    candidates.sort_by(|(path_a, score_a), (path_b, score_b)| {
        score_b
            .partial_cmp(score_a)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| path_a.cmp(path_b))
    });
    candidates.truncate(graph_result_quota(MAX_RESULTS, vector_hits));
    if candidates.is_empty() {
        ranked_results.truncate(limit);
        return 0;
    }

    let selected_paths: BTreeSet<String> =
        candidates.iter().map(|(path, _)| path.clone()).collect();
    let mut existing = BTreeMap::<String, ProjectSearchResult>::new();
    let mut ranked_paths = Vec::new();
    for result in ranked_results.drain(..) {
        let path = normalize_path(&result.path);
        ranked_paths.push(path.clone());
        existing.insert(path, result);
    }

    let mut graph_results = Vec::with_capacity(candidates.len());
    for (path, graph_score) in candidates {
        if let Some(result) = existing.remove(&path) {
            let mut result = result;
            result.graph_related_to = candidate_seeds
                .remove(&path)
                .unwrap_or_default()
                .into_iter()
                .collect();
            graph_results.push(result);
            continue;
        }
        let Some(page) = pages.get(&path) else {
            continue;
        };
        let related_titles = candidate_seeds
            .remove(&path)
            .unwrap_or_default()
            .into_iter()
            .collect::<Vec<_>>();
        let related = related_titles.join(", ");
        graph_results.push(ProjectSearchResult {
            path: page.path.clone(),
            title: page.title.clone(),
            snippet: format!("Graph neighbor of {related}"),
            title_match: false,
            score: graph_score / (RRF_K + 1.0),
            vector_score: None,
            images: extract_image_refs(&page.content),
            content: include_content.then(|| page.content.clone()),
            graph_related_to: related_titles,
        });
    }
    // Build one deterministic ranking for every topK (#829). Interleave
    // neighbors at fixed quota boundaries, keeping the first hit direct.
    let mut direct = ranked_paths
        .into_iter()
        .filter(|path| !selected_paths.contains(path))
        .filter_map(|path| existing.remove(&path));
    let mut neighbors = graph_results.into_iter();
    let mut graph_count = 0;
    for rank in 1..=limit {
        if graph_count < graph_result_quota(rank, vector_hits) {
            if let Some(hit) = neighbors.next() {
                ranked_results.push(hit);
                graph_count += 1;
                continue;
            }
        }
        if let Some(hit) = direct.next() {
            ranked_results.push(hit);
        } else if let Some(hit) = neighbors.next() {
            ranked_results.push(hit);
            graph_count += 1;
        } else {
            break;
        }
    }
    graph_count
}

fn normalize_graph_alias(value: &str) -> String {
    let key = value
        .split(['|', '#'])
        .next()
        .unwrap_or_default()
        .trim()
        .replace('\\', "/")
        .to_lowercase();
    let key = key.strip_prefix("./").unwrap_or(&key);
    let key = key.strip_prefix("wiki/").unwrap_or(key);
    key.strip_suffix(".md").unwrap_or(key).replace(' ', "-")
}

pub(crate) fn extract_graph_links(content: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut fence = None;
    for line in content.lines() {
        let trimmed = line.trim_start();
        let marker = trimmed.as_bytes().first().copied();
        if let Some(ch @ (b'`' | b'~')) = marker {
            let width = trimmed.bytes().take_while(|&b| b == ch).count();
            if width >= 3 {
                match fence {
                    None => fence = Some((ch, width)),
                    Some((open, min)) if ch == open && width >= min && trimmed[width..].trim().is_empty() => {
                        fence = None;
                    }
                    _ => {}
                }
                continue;
            }
        }
        if fence.is_some() || line.starts_with("    ") || line.starts_with('\t') {
            continue;
        }
        let mut rest = line;
        while let Some(start) = rest.find(['[', '`']) {
            rest = &rest[start..];
            if rest.starts_with('`') {
                let width = rest.bytes().take_while(|&b| b == b'`').count();
                let (delimiter, after) = rest.split_at(width);
                rest = after.split_once(delimiter).map_or(after, |(_, tail)| tail);
                continue;
            }
            if !rest.starts_with("[[") {
                rest = &rest[1..];
                continue;
            }
            rest = &rest[2..];
            let Some(end) = rest.find("]]") else {
                break;
            };
            let target = rest[..end].split('|').next().unwrap_or_default().trim();
            if !target.is_empty() {
                links.push(target.to_string());
            }
            rest = &rest[end + 2..];
        }
    }
    for related in extract_related_frontmatter(content) {
        if !links.contains(&related) {
            links.push(related);
        }
    }
    links
}

fn extract_related_frontmatter(content: &str) -> Vec<String> {
    let normalized = content.replace("\r\n", "\n");
    let Some(rest) = normalized.strip_prefix("---\n") else {
        return Vec::new();
    };
    let Some(end) = rest.find("\n---") else {
        return Vec::new();
    };
    let lines: Vec<&str> = rest[..end].lines().collect();
    let mut out = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        let Some(value) = line.trim().strip_prefix("related:") else {
            index += 1;
            continue;
        };
        let value = value.trim();
        if value.starts_with('[') && value.ends_with(']') {
            for item in value[1..value.len() - 1].split(',') {
                if let Some(item) = normalize_related_value(item) {
                    out.push(item);
                }
            }
        } else if value.is_empty() {
            index += 1;
            while index < lines.len() {
                let trimmed = lines[index].trim();
                let Some(item) = trimmed.strip_prefix('-') else {
                    break;
                };
                if let Some(item) = normalize_related_value(item) {
                    out.push(item);
                }
                index += 1;
            }
            continue;
        }
        index += 1;
    }
    out
}

fn normalize_related_value(value: &str) -> Option<String> {
    let value = value.trim().trim_matches('"').trim_matches('\'').trim();
    let value = value
        .strip_prefix("[[")
        .and_then(|value| value.strip_suffix("]]"))
        .unwrap_or(value)
        .trim();
    (!value.is_empty()).then(|| value.to_string())
}

fn search_mode(token_rank_empty: bool, vector_hits: usize, graph_hits: usize) -> &'static str {
    if graph_hits > 0 {
        "hybrid"
    } else if vector_hits == 0 {
        "keyword"
    } else if token_rank_empty {
        "vector"
    } else {
        "hybrid"
    }
}

#[derive(Debug, Clone)]
struct PageVectorResult {
    id: String,
    score: f32,
    chunk_text: String,
    heading_path: String,
}

async fn search_by_embedding(
    project_path: &str,
    query_embedding: Vec<f32>,
    top_k: usize,
) -> Result<Vec<PageVectorResult>, String> {
    let raw_chunks = vectorstore::vector_search_chunks(
        project_path.to_string(),
        query_embedding,
        (top_k * 3).max(30),
    )
        .await?;
    if raw_chunks.is_empty() {
        return Ok(vec![]);
    }

    let mut by_page: BTreeMap<String, Vec<vectorstore::ChunkSearchResult>> = BTreeMap::new();
    for chunk in raw_chunks {
        by_page
            .entry(chunk.page_id.clone())
            .or_default()
            .push(chunk);
    }

    let mut ranked = Vec::new();
    for (id, mut chunks) in by_page {
        chunks.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.chunk_index.cmp(&b.chunk_index))
        });
        let top_chunk = chunks[0].clone();
        let top = top_chunk.score;
        let tail: f32 = chunks.iter().skip(1).map(|chunk| chunk.score).sum();
        let blended = top + (tail * 0.3).min((1.0 - top).max(0.0));
        ranked.push(PageVectorResult {
            id,
            score: blended,
            chunk_text: top_chunk.chunk_text,
            heading_path: top_chunk.heading_path,
        });
    }
    ranked.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.id.cmp(&b.id))
    });
    ranked.truncate(top_k);
    Ok(ranked)
}

fn materialize_vector_only_results(
    vector_results: &[PageVectorResult],
    page_paths_by_vector_id: &BTreeMap<String, String>,
    legacy_page_paths: &BTreeMap<String, String>,
    project_path: &str,
    results: &mut Vec<ProjectSearchResult>,
    include_content: bool,
) {
    let mut known_paths: BTreeSet<String> = results
        .iter()
        .map(|result| normalize_path(&result.path))
        .collect();
    // Materialize path-qualified rows first. During migration a page can have
    // both a current row and a legacy basename row; the current score/snippet
    // must win regardless of the backend's result order.
    for qualified_only in [true, false] {
        for vr in vector_results {
            let rel = if qualified_only {
                page_paths_by_vector_id.get(&vr.id)
            } else if page_paths_by_vector_id.contains_key(&vr.id) {
                None
            } else {
                legacy_page_paths.get(&vr.id)
            };
            let Some(rel) = rel else {
                continue;
            };
            let normalized_rel = normalize_path(rel);
            if known_paths.contains(&normalized_rel) {
                continue;
            }
            let path = Path::new(project_path).join(rel);
            let Ok(content) = fs::read_to_string(&path) else {
                continue;
            };
            let file_name = Path::new(&rel)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let title = extract_title(&content, file_name);
            let snippet = build_vector_snippet(vr);
            results.push(ProjectSearchResult {
                path: rel.clone(),
                title,
                snippet,
                title_match: false,
                score: 0.0,
                vector_score: Some(vr.score),
                images: extract_image_refs(&content),
                content: include_content.then_some(content),
                graph_related_to: Vec::new(),
            });
            known_paths.insert(normalized_rel);
        }
    }
}

fn build_vector_snippet(result: &PageVectorResult) -> String {
    let mut text = result.chunk_text.trim().replace('\n', " ");
    if text.is_empty() {
        return String::new();
    }
    if text.chars().count() > SNIPPET_CONTEXT * 2 {
        text = text.chars().take(SNIPPET_CONTEXT * 2).collect::<String>();
        text.push_str("...");
    }
    let heading = result.heading_path.trim();
    if heading.is_empty() {
        text
    } else {
        format!("{heading}: {text}")
    }
}
fn is_query_separator(c: char) -> bool {
    c.is_whitespace()
        || c.is_ascii_punctuation()
        || matches!(
            c,
            '，' | '。'
                | '！'
                | '？'
                | '、'
                | '；'
                | '：'
                | '“'
                | '”'
                | '‘'
                | '’'
                | '（'
                | '）'
                | '·'
                | '～'
                | '…'
        )
}

pub(crate) fn is_stop_word(token: &str) -> bool {
    matches!(
        token,
        "的" | "是"
            | "了"
            | "什么"
            | "在"
            | "有"
            | "和"
            | "与"
            | "对"
            | "从"
            | "the"
            | "is"
            | "a"
            | "an"
            | "what"
            | "how"
            | "are"
            | "was"
            | "were"
            | "do"
            | "does"
            | "did"
            | "be"
            | "been"
            | "being"
            | "have"
            | "has"
            | "had"
            | "it"
            | "its"
            | "in"
            | "on"
            | "at"
            | "to"
            | "for"
            | "of"
            | "with"
            | "by"
            | "this"
            | "that"
            | "these"
            | "those"
    )
}

fn trim_query_punctuation(value: &str) -> String {
    value.trim_matches(is_query_separator).to_string()
}


pub fn extract_title(content: &str, file_name: &str) -> String {
    let has_frontmatter = content.starts_with("---");
    let mut in_frontmatter = has_frontmatter;
    let mut frontmatter_closed = false;
    for line in content.lines().skip(if has_frontmatter { 1 } else { 0 }) {
        let trimmed = line.trim();
        if in_frontmatter && trimmed == "---" {
            in_frontmatter = false;
            frontmatter_closed = true;
            continue;
        }
        if in_frontmatter && trimmed.starts_with("title:") {
            return trimmed
                .trim_start_matches("title:")
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_string();
        }
        if has_frontmatter && !frontmatter_closed {
            continue;
        }
        if let Some(title) = trimmed.strip_prefix("# ") {
            return title.trim().to_string();
        }
    }
    file_name.trim_end_matches(".md").replace('-', " ")
}

pub fn extract_image_refs(content: &str) -> Vec<SearchImageRef> {
    let mut out = Vec::new();
    let mut seen = BTreeSet::new();
    let mut rest = content;
    while let Some(start) = rest.find("![") {
        rest = &rest[start + 2..];
        let Some(alt_end) = rest.find("](") else {
            break;
        };
        let alt = &rest[..alt_end];
        rest = &rest[alt_end + 2..];
        let Some(url_end) = rest.find(')') else {
            break;
        };
        let url = &rest[..url_end];
        if !url.trim().is_empty()
            && !url.contains(char::is_whitespace)
            && seen.insert(url.to_string())
        {
            out.push(SearchImageRef {
                url: url.to_string(),
                alt: alt.to_string(),
            });
        }
        rest = &rest[url_end + 1..];
    }
    out
}

pub(crate) async fn fetch_embedding_with_retry(
    text: &str,
    cfg: &SearchEmbeddingConfig,
    max_retries: usize,
) -> Result<Vec<f32>, String> {
    let mut current = text.to_string();
    let mut attempts = 0usize;
    loop {
        attempts += 1;
        match fetch_embedding_once(&current, cfg).await {
            Ok(embedding) => return Ok(embedding),
            Err(EmbeddingFetchError::Oversize(message)) => {
                if attempts <= max_retries
                    && current.len() > 64
                    && halve_text_on_char_boundary(&mut current)
                {
                    eprintln!(
                        "[Embedding] auto-halving after oversize error at {} chars; retrying at {} chars ({attempts}/{})",
                        text.chars().count(),
                        current.chars().count(),
                        max_retries + 1
                    );
                    continue;
                }
                return Err(format!(
                    "Endpoint rejected input even at {} chars. Lower Settings -> Embedding -> Max Chunk Chars. {message}",
                    current.len()
                ));
            }
            Err(EmbeddingFetchError::Other(message)) => return Err(message),
        }
    }
}

pub(crate) async fn fetch_embedding_batch(
    texts: &[String],
    cfg: &SearchEmbeddingConfig,
) -> Result<Vec<Vec<f32>>, String> {
    if texts.is_empty() || texts.len() > 64 {
        return Err("Embedding batch must contain between 1 and 64 inputs".to_string());
    }
    if is_google_embedding_config(cfg) || is_doubao_multimodal_embedding_config(cfg) {
        return Err(
            "This embedding provider does not use the OpenAI-compatible batch format".to_string(),
        );
    }

    match fetch_embedding_batch_once(texts, cfg).await {
        Ok(vectors) => Ok(vectors),
        Err(error) => {
            let can_split = texts.len() > 1
                && matches!(
                    &error,
                    EmbeddingBatchError::Timeout(_) | EmbeddingBatchError::Oversize(_)
                );
            if can_split {
                let midpoint = texts.len() / 2;
                eprintln!(
                    "[Embedding] splitting batch of {} inputs after a timeout or provider size error",
                    texts.len()
                );
                let mut left = Box::pin(fetch_embedding_batch(&texts[..midpoint], cfg)).await?;
                let right = Box::pin(fetch_embedding_batch(&texts[midpoint..], cfg)).await?;
                left.extend(right);
                return Ok(left);
            }
            if texts.len() == 1 && matches!(&error, EmbeddingBatchError::Oversize(_)) {
                return fetch_embedding_with_retry(&texts[0], cfg, 3)
        .await
                    .map(|embedding| vec![embedding]);
            }
            Err(match error {
                EmbeddingBatchError::Timeout(message)
                | EmbeddingBatchError::Oversize(message)
                | EmbeddingBatchError::Other(message) => message,
            })
        }
    }
}

enum EmbeddingBatchError {
    Timeout(String),
    Oversize(String),
    Other(String),
}

fn embedding_batch_transport_error(
    error: reqwest::Error,
    texts: &[String],
    timeout_secs: u64,
    stage: &str,
) -> EmbeddingBatchError {
    if error.is_timeout() {
        let chars = texts.iter().map(|text| text.chars().count()).sum::<usize>();
        return EmbeddingBatchError::Timeout(format!(
            "Embedding batch of {} chunks / {chars} chars exceeded the {timeout_secs}s request timeout: {error}",
            texts.len()
        ));
    }
    EmbeddingBatchError::Other(format!("Embedding batch {stage} failed: {error}"))
}

async fn fetch_embedding_batch_once(
    texts: &[String],
    cfg: &SearchEmbeddingConfig,
) -> Result<Vec<Vec<f32>>, EmbeddingBatchError> {
    let endpoint = volcengine_embedding_endpoint(cfg);
    let timeout_secs = embedding_request_timeout_secs(cfg);
    let mut req = crate::proxy::configure_http_client(reqwest::Client::builder())
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| EmbeddingBatchError::Other(format!("Embedding HTTP client error: {e}")))?
        .post(&endpoint)
        .header("Content-Type", "application/json");
    if is_local_or_private_http_endpoint(&endpoint) {
        req = req.header("Origin", "http://localhost");
    }
    if !cfg.api_key.trim().is_empty() {
        req = req.bearer_auth(cfg.api_key.trim());
    }
    if let Some(extra) = cfg.extra_headers.as_ref() {
        for (name, value) in extra {
            let name = name.trim();
            let value = value.trim();
            if !name.is_empty()
                && !value.is_empty()
                && is_safe_extra_header_name(name)
                && !is_reserved_extra_header_name(name)
            {
                req = req.header(name, value);
            }
        }
    }
    let response = req
        .json(&json!({ "model": cfg.model, "input": texts }))
        .send()
        .await
        .map_err(|error| embedding_batch_transport_error(error, texts, timeout_secs, "request"))?;
    let status = response.status();
    let response_text = response.text().await.map_err(|error| {
        embedding_batch_transport_error(error, texts, timeout_secs, "response read")
    })?;
    if !status.is_success() {
        let preview = response_text.chars().take(200).collect::<String>();
        if looks_like_oversize_error(status.as_u16(), &response_text) {
            return Err(EmbeddingBatchError::Oversize(format!(
                "Embedding batch API HTTP {status}: {preview}"
            )));
        }
        return Err(EmbeddingBatchError::Other(format!(
            "Embedding batch API HTTP {status}: {preview}"
        )));
    }
    let data: Value = serde_json::from_str(&response_text).map_err(|e| {
        EmbeddingBatchError::Other(format!(
            "Embedding batch response parse failed: {e}: {}",
            response_text.chars().take(200).collect::<String>()
        ))
    })?;
    parse_embedding_batch_values(&data, texts.len()).map_err(EmbeddingBatchError::Other)
}

pub(crate) fn supports_embedding_batch(cfg: &SearchEmbeddingConfig) -> bool {
    !is_google_embedding_config(cfg) && !is_doubao_multimodal_embedding_config(cfg)
}

fn parse_embedding_batch_values(data: &Value, expected: usize) -> Result<Vec<Vec<f32>>, String> {
    let entries = data
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| "Embedding batch response missing data array".to_string())?;
    if entries.len() != expected {
        return Err(format!(
            "Embedding batch returned {} vectors for {expected} inputs",
            entries.len()
        ));
    }
    let mut indexed = Vec::with_capacity(entries.len());
    for (position, entry) in entries.iter().enumerate() {
        let index = entry
            .get("index")
            .and_then(Value::as_u64)
            .map(|value| value as usize)
            .unwrap_or(position);
        if index >= expected {
            return Err("Embedding batch response contains an out-of-range index".to_string());
        }
        let values = entry
            .get("embedding")
            .and_then(Value::as_array)
            .ok_or_else(|| "Embedding batch response missing vector".to_string())?;
        let mut vector = Vec::with_capacity(values.len());
        for value in values {
            let number = value
                .as_f64()
                .ok_or_else(|| "Embedding batch response contains non-number values".to_string())?;
            if !number.is_finite() {
                return Err("Embedding batch response contains non-finite values".to_string());
            }
            vector.push(number as f32);
        }
        if vector.is_empty() {
            return Err("Embedding batch response vector is empty".to_string());
        }
        indexed.push((index, vector));
    }
    indexed.sort_by_key(|(index, _)| *index);
    if indexed.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return Err("Embedding batch response contains duplicate indexes".to_string());
    }
    let dimension = indexed.first().map(|(_, vector)| vector.len()).unwrap_or(0);
    if indexed.iter().any(|(_, vector)| vector.len() != dimension) {
        return Err("Embedding batch response contains inconsistent vector dimensions".to_string());
    }
    Ok(indexed.into_iter().map(|(_, vector)| vector).collect())
}

fn halve_text_on_char_boundary(text: &mut String) -> bool {
    let char_count = text.chars().count();
    if char_count <= 1 {
        return false;
    }
    let keep = (char_count / 2).max(1);
    *text = text.chars().take(keep).collect();
    true
}

enum EmbeddingFetchError {
    Oversize(String),
    Other(String),
}

async fn fetch_embedding_once(
    text: &str,
    cfg: &SearchEmbeddingConfig,
) -> Result<Vec<f32>, EmbeddingFetchError> {
    let is_google = is_google_embedding_config(cfg);
    let is_doubao_multimodal = is_doubao_multimodal_embedding_config(cfg);
    let endpoint = if is_google {
        google_embedding_endpoint(cfg)
    } else {
        volcengine_embedding_endpoint(cfg)
    };
    let timeout_secs = embedding_request_timeout_secs(cfg);
    let mut req = crate::proxy::configure_http_client(reqwest::Client::builder())
        .timeout(std::time::Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| EmbeddingFetchError::Other(format!("Embedding HTTP client error: {e}")))?
        .post(&endpoint)
        .header("Content-Type", "application/json");
    // Browser-based local model servers often require a browser-like
    // Origin even when the request is routed through Rust. Keep this
    // reserved so user-supplied extra headers cannot override it.
    if is_local_or_private_http_endpoint(&endpoint) {
        req = req.header("Origin", "http://localhost");
    }
    if !cfg.api_key.trim().is_empty() {
        if is_google {
            req = req.header("x-goog-api-key", cfg.api_key.trim());
        } else {
            req = req.bearer_auth(cfg.api_key.trim());
        }
    }
    if let Some(extra) = cfg.extra_headers.as_ref() {
        for (name, value) in extra {
            let trimmed = name.trim();
            let value = value.trim();
            if trimmed.is_empty() || value.is_empty() || !is_safe_extra_header_name(trimmed) {
                continue;
            }
            if is_reserved_extra_header_name(trimmed) {
                continue;
            }
            req = req.header(trimmed, value);
        }
    }
    let body = if is_google {
        google_embedding_body(&cfg.model, text, cfg.output_dimensionality)
    } else if is_doubao_multimodal {
        doubao_multimodal_embedding_body(&cfg.model, text)
    } else {
        json!({ "model": cfg.model, "input": text })
    };
    let resp = req
        .json(&body)
        .send()
        .await
        .map_err(|e| EmbeddingFetchError::Other(format!("Embedding request failed: {e}")))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| EmbeddingFetchError::Other(format!("Embedding response read failed: {e}")))?;
    if !status.is_success() {
        let preview = text.chars().take(200).collect::<String>();
        if looks_like_oversize_error(status.as_u16(), &text) {
            return Err(EmbeddingFetchError::Oversize(format!(
                "Embedding API HTTP {status}: {preview}"
            )));
        }
        return Err(EmbeddingFetchError::Other(format!(
            "Embedding API HTTP {status}: {preview}"
        )));
    }
    let data: Value = serde_json::from_str(&text).map_err(|e| {
        EmbeddingFetchError::Other(format!(
            "Embedding response parse failed: {e}: {}",
            text.chars().take(200).collect::<String>()
        ))
    })?;
    parse_embedding_values(&data, is_google, is_doubao_multimodal)
        .map_err(EmbeddingFetchError::Other)
}

fn looks_like_oversize_error(status: u16, body: &str) -> bool {
    if status == 413 {
        return true;
    }
    let lower = body.to_lowercase();
    lower.contains("too long")
        || lower.contains("maximum context")
        || lower.contains("max_tokens")
        || lower.contains("max tokens")
        || lower.contains("context length")
        || lower.contains("token limit")
        || lower.contains("exceeds")
        || lower.contains("input length")
}

fn parse_embedding_values(
    data: &Value,
    is_google: bool,
    is_doubao_multimodal: bool,
) -> Result<Vec<f32>, String> {
    let values = if is_google {
        data.get("embedding")
            .and_then(|v| v.get("values"))
            .and_then(Value::as_array)
    } else if is_doubao_multimodal {
        data.get("data")
            .and_then(|v| v.get("embedding"))
            .and_then(Value::as_array)
    } else {
        data.get("data")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|v| v.get("embedding"))
            .and_then(Value::as_array)
    }
    .ok_or_else(|| "Embedding response missing vector".to_string())?;
    let mut out = Vec::with_capacity(values.len());
    for value in values {
        let n = value
            .as_f64()
            .ok_or_else(|| "Embedding response contains non-number values".to_string())?;
        if !n.is_finite() {
            return Err("Embedding response contains non-finite values".to_string());
        }
        out.push(n as f32);
    }
    if out.is_empty() {
        return Err("Embedding response vector is empty".to_string());
    }
    Ok(out)
}

fn is_safe_extra_header_name(name: &str) -> bool {
    !name.is_empty()
        && name.bytes().all(|b| {
            matches!(
                b,
                b'!' | b'#'
                    | b'$'
                    | b'%'
                    | b'&'
                    | b'\''
                    | b'*'
                    | b'+'
                    | b'-'
                    | b'.'
                    | b'^'
                    | b'_'
                    | b'`'
                    | b'|'
                    | b'~'
                    | b'0'..=b'9'
                    | b'A'..=b'Z'
                    | b'a'..=b'z'
            )
        })
}

fn is_reserved_extra_header_name(name: &str) -> bool {
    matches!(
        name.trim().to_ascii_lowercase().as_str(),
        "authorization" | "content-type" | "host" | "content-length" | "origin" | "x-goog-api-key"
    )
}

fn is_google_embedding_config(cfg: &SearchEmbeddingConfig) -> bool {
    let endpoint = cfg.endpoint.to_lowercase();
    endpoint.contains("generativelanguage.googleapis.com") || endpoint.contains(":embedcontent")
}

fn is_local_or_private_http_endpoint(endpoint: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(endpoint) else {
        return false;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host
        .trim_matches('[')
        .trim_matches(']')
        .to_ascii_lowercase();
    if matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1") {
        return true;
    }
    let octets = host
        .split('.')
        .map(str::parse::<u8>)
        .collect::<Result<Vec<_>, _>>();
    let Ok(octets) = octets else {
        return false;
    };
    if octets.len() != 4 {
        return false;
    }
    octets[0] == 10
        || (octets[0] == 172 && (16..=31).contains(&octets[1]))
        || (octets[0] == 192 && octets[1] == 168)
        || octets[0] == 127
}

fn is_volcengine_embedding_endpoint(endpoint: &str) -> bool {
    let host = reqwest::Url::parse(endpoint)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.to_lowercase()))
        .unwrap_or_else(|| {
            let trimmed = endpoint.trim();
            trimmed
                .split_once("://")
                .map(|(_, rest)| rest)
                .unwrap_or(trimmed)
                .split(['/', '?', '#'])
                .next()
                .unwrap_or("")
                .to_lowercase()
        });
    host == "volces.com" || host.ends_with(".volces.com") || host.contains("volcengine")
}

fn is_doubao_multimodal_embedding_config(cfg: &SearchEmbeddingConfig) -> bool {
    cfg.model
        .trim()
        .to_lowercase()
        .contains("doubao-embedding-vision")
}

fn volcengine_embedding_endpoint(cfg: &SearchEmbeddingConfig) -> String {
    let raw = cfg.endpoint.trim();
    if !is_volcengine_embedding_endpoint(raw) {
        return raw.to_string();
    }
    let suffix = if is_doubao_multimodal_embedding_config(cfg) {
        "/embeddings/multimodal"
    } else {
        "/embeddings"
    };
    append_endpoint_path(raw, suffix)
}

fn append_endpoint_path(endpoint: &str, target_suffix: &str) -> String {
    let suffix = target_suffix.trim_start_matches('/');
    match reqwest::Url::parse(endpoint) {
        Ok(mut url) => {
            let path = url.path().trim_end_matches('/').to_string();
            let lower_path = path.to_lowercase();
            let lower_suffix = format!("/{}", suffix.to_lowercase());
            if lower_path.ends_with(&lower_suffix) {
                url.set_path(if path.is_empty() { "/" } else { &path });
                return url.to_string();
            }
            if lower_path.ends_with("/embeddings/multimodal") && lower_suffix == "/embeddings" {
                let base = path.trim_end_matches("/multimodal");
                url.set_path(if base.is_empty() { "/" } else { base });
                return url.to_string();
            }
            if lower_path.ends_with("/embeddings") && lower_suffix == "/embeddings/multimodal" {
                url.set_path(&format!("{path}/multimodal"));
                return url.to_string();
            }
            let next = format!("{path}/{suffix}").replace("//", "/");
            url.set_path(&next);
            url.to_string()
        }
        Err(_) => {
            let (base, query) = endpoint.split_once('?').unwrap_or((endpoint, ""));
            let trimmed = base.trim_end_matches('/');
            let lower = trimmed.to_lowercase();
            let lower_suffix = format!("/{}", suffix.to_lowercase());
            let next = if lower.ends_with(&lower_suffix) {
                trimmed.to_string()
            } else if lower.ends_with("/embeddings/multimodal") && lower_suffix == "/embeddings" {
                trimmed.trim_end_matches("/multimodal").to_string()
            } else if lower.ends_with("/embeddings") && lower_suffix == "/embeddings/multimodal" {
                format!("{trimmed}/multimodal")
            } else {
                format!("{trimmed}/{suffix}")
            };
            if query.is_empty() {
                next
            } else {
                format!("{next}?{query}")
            }
        }
    }
}

fn google_embedding_endpoint(cfg: &SearchEmbeddingConfig) -> String {
    let raw = strip_google_api_key_query(cfg.endpoint.trim())
        .trim_end_matches('/')
        .to_string();
    if raw.to_lowercase().contains(":batchembedcontents") {
        return raw
            .replace(":batchEmbedContents", ":embedContent")
            .replace(":batchembedcontents", ":embedContent");
    }
    if raw.to_lowercase().contains(":embedcontent") {
        return raw;
    }
    let model = cfg.model.trim().trim_start_matches("models/");
    if raw.to_lowercase().contains("/models/") {
        format!("{raw}:embedContent")
    } else {
        format!("{raw}/models/{model}:embedContent")
    }
}

fn strip_google_api_key_query(endpoint: &str) -> String {
    if !endpoint.contains('?') {
        return endpoint.to_string();
    }
    match reqwest::Url::parse(endpoint) {
        Ok(mut url) => {
            let kept = url
                .query_pairs()
                .filter(|(key, _)| !key.eq_ignore_ascii_case("key"))
                .map(|(key, value)| (key.into_owned(), value.into_owned()))
                .collect::<Vec<_>>();
            url.query_pairs_mut().clear().extend_pairs(kept);
            url.to_string().trim_end_matches('?').to_string()
        }
        Err(_) => endpoint
            .split_once('?')
            .map(|(base, query)| {
                let kept = query
                    .split('&')
                    .filter(|pair| {
                        let key = pair.split_once('=').map(|(k, _)| k).unwrap_or(*pair);
                        !key.eq_ignore_ascii_case("key")
                    })
                    .collect::<Vec<_>>();
                if kept.is_empty() {
                    base.to_string()
                } else {
                    format!("{base}?{}", kept.join("&"))
                }
            })
            .unwrap_or_else(|| endpoint.to_string()),
    }
}

fn google_embedding_body(model: &str, text: &str, output_dimensionality: Option<f64>) -> Value {
    let model_path = if model.trim().starts_with("models/") {
        model.trim().to_string()
    } else {
        format!("models/{}", model.trim())
    };
    let mut body = json!({
        "model": model_path,
        "content": { "parts": [{ "text": text }] },
    });
    if let Some(dim) = output_dimensionality
        .filter(|dim| dim.is_finite() && *dim >= 1.0)
        .map(|dim| dim.floor() as u32)
    {
        body["output_dimensionality"] = json!(dim);
    }
    body
}

fn doubao_multimodal_embedding_body(model: &str, text: &str) -> Value {
    json!({
        "model": model,
        "encoding_format": "float",
        "input": [{ "type": "text", "text": text }],
    })
}

pub fn build_snippet(content: &str, query: &str) -> String {
    let lower = content.to_lowercase();
    let q = query.to_lowercase();
    let idx = lower.find(&q).unwrap_or(0);
    let char_positions: Vec<usize> = content.char_indices().map(|(idx, _)| idx).collect();
    if char_positions.is_empty() {
        return String::new();
    }
    let match_char = char_positions
        .iter()
        .position(|byte| *byte >= idx)
        .unwrap_or(char_positions.len().saturating_sub(1));
    let query_chars = query.chars().count().max(1);
    let start_char = match_char.saturating_sub(SNIPPET_CONTEXT);
    let end_char = (match_char + query_chars + SNIPPET_CONTEXT).min(char_positions.len());
    let start = char_positions[start_char];
    let end = if end_char < char_positions.len() {
        char_positions[end_char]
    } else {
        content.len()
    };
    let mut snippet = content[start..end].replace('\n', " ");
    if start > 0 {
        snippet = format!("...{snippet}");
    }
    if end < content.len() {
        snippet.push_str("...");
    }
    snippet
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/")
}

fn relative_to_project(project_path: &str, path: &Path) -> String {
    let root = Path::new(project_path);
    path.strip_prefix(root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|_| path.to_string_lossy().replace('\\', "/"))
}

fn file_stem(path: &str) -> String {
    Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}

fn vector_page_id(path: &str) -> Option<String> {
    let normalized = normalize_path(path);
    let wiki_relative = normalized.strip_prefix("wiki/").unwrap_or(&normalized);
    if wiki_relative.len() < 3
        || !wiki_relative[wiki_relative.len() - 3..].eq_ignore_ascii_case(".md")
    {
        return None;
    }
    let id = wiki_relative[..wiki_relative.len() - 3].trim_matches('/');
    (!id.is_empty()).then(|| id.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn tmp_project() -> PathBuf {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let id = COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!("llm-wiki-search-test-{id}"));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join("wiki/concepts")).unwrap();
        path
    }

    fn write_page(root: &Path, rel: &str, content: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn result(path: &str) -> ProjectSearchResult {
        ProjectSearchResult {
            path: path.to_string(),
            title: path.to_string(),
            snippet: String::new(),
            title_match: false,
            score: 0.0,
            vector_score: None,
            images: vec![],
            content: None,
            graph_related_to: Vec::new(),
        }
    }

    #[test]
    fn extracts_image_refs_without_duplicates() {
        let refs = extract_image_refs("![a](wiki/media/x.png)\n![b](wiki/media/x.png)");
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].alt, "a");
    }

    #[test]
    fn graph_links_ignore_example_code() {
        let links = extract_graph_links(
            "~~~md\n[[example]]\n~~~\n`[[inline]]` [[real|label]]\n    [[indent]]\n[[end]]",
        );
        assert_eq!(links, vec!["real", "end"]);
    }

    #[test]
    fn graph_links_include_frontmatter_related_and_dedupe_body_links() {
        let links = extract_graph_links("---\nrelated: [foo, \"[[bar]]\"]\n---\n# Page\n[[foo]]");
        assert_eq!(links, vec!["bar", "foo"]);

        let block_links = extract_graph_links(
            "---\r\nrelated:\r\n  - wiki/entities/alpha.md\r\n  - beta\r\n---\r\n# Page",
        );
        assert_eq!(block_links, vec!["wiki/entities/alpha.md", "beta"]);
    }

    #[test]
    fn extract_title_uses_frontmatter_or_heading_not_body_title_lines() {
        let with_frontmatter = "---\ntitle: Real Title\n---\n\ntitle: Body Label\n# Heading";
        assert_eq!(
            extract_title(with_frontmatter, "fallback-name.md"),
            "Real Title"
        );

        let without_frontmatter = "intro\ntitle: Body Label\n# Real Heading";
        assert_eq!(
            extract_title(without_frontmatter, "fallback-name.md"),
            "Real Heading"
        );

        assert_eq!(
            extract_title("plain body", "vector-database.md"),
            "vector database"
        );
    }

    #[test]
    fn explicit_query_embedding_is_validated() {
        assert!(validate_query_embedding(vec![0.1, 0.2]).is_ok());
        assert!(validate_query_embedding(vec![]).is_err());
        assert!(validate_query_embedding(vec![f32::NAN]).is_err());
        assert!(validate_query_embedding(vec![f32::INFINITY]).is_err());
    }

    #[test]
    fn google_embedding_endpoint_strips_key_and_normalizes_batch_endpoint() {
        let cfg = SearchEmbeddingConfig {
            enabled: true,
            endpoint: "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents?key=URL_KEY&alt=json".to_string(),
            api_key: "HEADER_KEY".to_string(),
            model: "gemini-embedding-001".to_string(),
            output_dimensionality: Some(768.0),
            extra_headers: None,
            max_chunk_chars: None,
            overlap_chunk_chars: None,
            batch_size: None,
            request_timeout_secs: None,
        };

        let endpoint = google_embedding_endpoint(&cfg);
        assert!(endpoint.contains(":embedContent"));
        assert!(!endpoint.contains(":batchEmbedContents"));
        assert!(!endpoint.contains("URL_KEY"));
        assert!(endpoint.contains("alt=json"));

        let body = google_embedding_body("gemini-embedding-001", "hello", Some(768.0));
        assert_eq!(body["model"], "models/gemini-embedding-001");
        assert_eq!(body["output_dimensionality"], 768);
    }

    #[test]
    fn volcengine_embedding_endpoint_only_appends_for_volcengine_hosts() {
        let cfg = SearchEmbeddingConfig {
            enabled: true,
            endpoint: "https://ark.cn-beijing.volces.com/api/v3".to_string(),
            api_key: "ARK_KEY".to_string(),
            model: "doubao-embedding-text-240715".to_string(),
            output_dimensionality: None,
            extra_headers: None,
            max_chunk_chars: None,
            overlap_chunk_chars: None,
            batch_size: None,
            request_timeout_secs: None,
        };
        assert_eq!(
            volcengine_embedding_endpoint(&cfg),
            "https://ark.cn-beijing.volces.com/api/v3/embeddings"
        );

        let custom = SearchEmbeddingConfig {
            endpoint: "https://gateway.example.com/proxy/volcengine?upstream=volces.com"
                .to_string(),
            ..cfg.clone()
        };
        assert_eq!(
            volcengine_embedding_endpoint(&custom),
            "https://gateway.example.com/proxy/volcengine?upstream=volces.com"
        );
    }

    #[test]
    fn doubao_multimodal_endpoint_and_body_use_vision_shape() {
        let cfg = SearchEmbeddingConfig {
            enabled: true,
            endpoint: "https://ark.cn-beijing.volces.com/api/v3/embeddings?trace=1".to_string(),
            api_key: "ARK_KEY".to_string(),
            model: "doubao-embedding-vision".to_string(),
            output_dimensionality: None,
            extra_headers: None,
            max_chunk_chars: None,
            overlap_chunk_chars: None,
            batch_size: None,
            request_timeout_secs: None,
        };

        assert_eq!(
            volcengine_embedding_endpoint(&cfg),
            "https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal?trace=1"
        );

        let body = doubao_multimodal_embedding_body("doubao-embedding-vision", "hello");
        assert_eq!(body["model"], "doubao-embedding-vision");
        assert_eq!(body["encoding_format"], "float");
        assert_eq!(body["input"][0]["type"], "text");
        assert_eq!(body["input"][0]["text"], "hello");
    }

    #[test]
    fn volcengine_embedding_endpoint_does_not_duplicate_existing_suffixes() {
        let cfg = SearchEmbeddingConfig {
            enabled: true,
            endpoint: "https://ARK.cn-beijing.volces.com/api/v3/embeddings".to_string(),
            api_key: "ARK_KEY".to_string(),
            model: "doubao-embedding-text-240715".to_string(),
            output_dimensionality: None,
            extra_headers: None,
            max_chunk_chars: None,
            overlap_chunk_chars: None,
            batch_size: None,
            request_timeout_secs: None,
        };
        assert_eq!(
            volcengine_embedding_endpoint(&cfg),
            "https://ark.cn-beijing.volces.com/api/v3/embeddings"
        );

        let vision = SearchEmbeddingConfig {
            endpoint: "https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal".to_string(),
            model: "doubao-embedding-vision".to_string(),
            ..cfg.clone()
        };
        assert_eq!(
            volcengine_embedding_endpoint(&vision),
            "https://ark.cn-beijing.volces.com/api/v3/embeddings/multimodal"
        );

        let text_on_multimodal_endpoint = SearchEmbeddingConfig {
            model: "doubao-embedding-text-240715".to_string(),
            ..vision
        };
        assert_eq!(
            volcengine_embedding_endpoint(&text_on_multimodal_endpoint),
            "https://ark.cn-beijing.volces.com/api/v3/embeddings"
        );
    }

    #[test]
    fn doubao_multimodal_detection_is_model_driven_for_custom_gateways() {
        let cfg = SearchEmbeddingConfig {
            enabled: true,
            endpoint: "https://gateway.example.com/ark/embeddings/multimodal".to_string(),
            api_key: "KEY".to_string(),
            model: "doubao-embedding-vision".to_string(),
            output_dimensionality: None,
            extra_headers: None,
            max_chunk_chars: None,
            overlap_chunk_chars: None,
            batch_size: None,
            request_timeout_secs: None,
        };

        assert!(is_doubao_multimodal_embedding_config(&cfg));
        assert_eq!(
            volcengine_embedding_endpoint(&cfg),
            "https://gateway.example.com/ark/embeddings/multimodal"
        );

        let body = doubao_multimodal_embedding_body(&cfg.model, "hello");
        assert_eq!(body["input"][0]["type"], "text");
        assert_eq!(body["input"][0]["text"], "hello");
    }

    #[test]
    fn doubao_multimodal_response_shape_is_distinct_from_openai_shape() {
        let values =
            parse_embedding_values(&json!({ "data": { "embedding": [0.1, 0.2] } }), false, true)
                .expect("vision response should parse");
        assert_eq!(values, vec![0.1, 0.2]);

        assert!(
            parse_embedding_values(&json!({ "data": [{ "embedding": [0.1] }] }), false, true,)
                .is_err()
        );
    }

    #[test]
    fn extra_embedding_header_names_are_validated_and_reserved_names_are_skipped() {
        assert!(is_safe_extra_header_name("X-Model-Provider-Id"));
        assert!(is_safe_extra_header_name("x_trace.id"));
        assert!(!is_safe_extra_header_name(""));
        assert!(!is_safe_extra_header_name("Bad Header"));
        assert!(!is_safe_extra_header_name("中文"));

        assert!(is_reserved_extra_header_name("Authorization"));
        assert!(is_reserved_extra_header_name("content-type"));
        assert!(is_reserved_extra_header_name("Origin"));
        assert!(is_reserved_extra_header_name("X-Goog-Api-Key"));
        assert!(!is_reserved_extra_header_name("X-Model-Provider-Id"));
    }

    #[test]
    fn embedding_origin_header_is_limited_to_local_or_private_endpoints() {
        assert!(is_local_or_private_http_endpoint(
            "http://127.0.0.1:1234/v1/embeddings"
        ));
        assert!(is_local_or_private_http_endpoint(
            "http://192.168.1.20:11434/v1/embeddings"
        ));
        assert!(is_local_or_private_http_endpoint(
            "http://172.16.0.5/v1/embeddings"
        ));
        assert!(!is_local_or_private_http_endpoint(
            "https://api.openai.com/v1/embeddings"
        ));
    }

    #[test]
    fn embedding_halving_never_splits_cjk_codepoints() {
        let mut text = "默会知识库".to_string();
        assert!(halve_text_on_char_boundary(&mut text));
        assert_eq!(text, "默会");
    }

    #[test]
    fn google_embedding_body_floors_positive_dimensions_and_omits_invalid_values() {
        let body = google_embedding_body("gemini-embedding-001", "hello", Some(1.9));
        assert_eq!(body["output_dimensionality"], 1);

        let zero = google_embedding_body("gemini-embedding-001", "hello", Some(0.0));
        assert!(zero.get("output_dimensionality").is_none());

        let negative = google_embedding_body("gemini-embedding-001", "hello", Some(-4.0));
        assert!(negative.get("output_dimensionality").is_none());
    }

    #[test]
    fn rrf_combines_token_and_vector_ranks_and_keeps_vector_score() {
        let mut results = vec![
            result("wiki/concepts/both.md"),
            result("wiki/concepts/token-only.md"),
            result("wiki/concepts/vector-only.md"),
        ];
        let token_rank = BTreeMap::from([
            ("wiki/concepts/both.md".to_string(), 1),
            ("wiki/concepts/token-only.md".to_string(), 2),
        ]);
        let vector_rank = BTreeMap::from([("both".to_string(), 1), ("vector-only".to_string(), 2)]);
        let vector_score =
            BTreeMap::from([("both".to_string(), 0.95), ("vector-only".to_string(), 0.8)]);

        let legacy_page_paths = BTreeMap::from([
            ("both".to_string(), "wiki/concepts/both.md".to_string()),
            (
                "vector-only".to_string(),
                "wiki/concepts/vector-only.md".to_string(),
            ),
        ]);
        apply_rrf_scores(
            &mut results,
            &token_rank,
            &vector_rank,
            &vector_score,
            &legacy_page_paths,
            None,
            "",
        );
        results.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap());

        assert_eq!(results[0].path, "wiki/concepts/both.md");
        assert!((results[0].score - (1.0 / 61.0 + 1.0 / 61.0)).abs() < 0.000001);
        assert_eq!(results[0].vector_score, Some(0.95));
        assert!((results[1].score - (1.0 / 62.0)).abs() < 0.000001);
        assert!((results[2].score - (1.0 / 62.0)).abs() < 0.000001);
    }

    #[test]
    fn search_mode_distinguishes_keyword_vector_and_hybrid() {
        assert_eq!(search_mode(false, 0, 0), "keyword");
        assert_eq!(search_mode(true, 3, 0), "vector");
        assert_eq!(search_mode(false, 3, 0), "hybrid");
        assert_eq!(search_mode(false, 0, 1), "hybrid");
    }

    #[test]
    fn graph_search_ignores_ambiguous_stems_and_prioritizes_paths() {
        let mut pages = BTreeMap::new();
        for path in ["wiki/start.md", "wiki/a/same.md", "wiki/b/same.md", "wiki/z.md"] {
            pages.insert(
                path.to_string(),
                GraphPage {
                    path: path.to_string(),
                    title: "a/same".to_string(),
                    content: String::new(),
                    links: vec![],
                },
            );
        }
        for (link, count) in [("same", 0), ("./wiki/a/same.MD#part", 1), ("a/same", 1)] {
            pages.get_mut("wiki/start.md").unwrap().links = vec![link.to_string()];
            let mut hits = vec![result("wiki/start.md")];
            assert_eq!(blend_graph_results(&mut hits, &pages, 5, 0, false), count);
            if count == 1 {
                assert_eq!(hits[1].path, "wiki/a/same.md");
            }
        }
    }

    #[test]
    fn graph_search_keeps_exact_paths_when_normalized_paths_collide() {
        let mut pages = BTreeMap::new();
        for path in ["wiki/start.md", "wiki/a/One Two.md", "wiki/a/one-two.md"] {
            pages.insert(
                path.to_string(),
                GraphPage {
                    path: path.to_string(),
                    title: path.to_string(),
                    content: String::new(),
                    links: vec![],
                },
            );
        }
        pages.get_mut("wiki/start.md").unwrap().links = vec!["wiki/a/One Two.md#part".into()];
        let mut hits = vec![result("wiki/start.md")];
        assert_eq!(blend_graph_results(&mut hits, &pages, 5, 0, false), 1);
        assert_eq!(hits[1].path, "wiki/a/One Two.md");
    }

    #[test]
    fn graph_ranking_is_a_stable_prefix_for_every_limit() {
        let mut pages = BTreeMap::new();
        let mut hits = Vec::new();
        for i in 0..60 {
            let path = format!("wiki/page-{i}.md");
            pages.insert(path.clone(), GraphPage {
                path: path.clone(),
                title: format!("page-{i}"),
                content: String::new(),
                links: vec![format!("page-{}", i + 38)],
            });
            if i < 40 {
                hits.push(result(&path));
            }
        }
        for vectors in [0, 12, 50] {
            let mut full = hits.clone();
            blend_graph_results(&mut full, &pages, MAX_RESULTS, vectors, false);
            assert!(full.len() >= 40);
            for k in 1..=MAX_RESULTS {
                let mut prefix = hits.clone();
                let count = blend_graph_results(&mut prefix, &pages, k, vectors, false);
                assert_eq!(prefix.len(), k.min(full.len()));
                assert_eq!(count, prefix.iter().filter(|r| !r.graph_related_to.is_empty()).count());
                for (a, b) in prefix.iter().zip(&full) {
                    assert_eq!(a.path, b.path);
                    assert_eq!(a.score, b.score);
                }
            }
        }
    }

    #[test]
    fn graph_quota_scales_from_thirty_to_fifteen_percent() {
        assert_eq!(graph_result_quota(1, 0), 0);
        assert_eq!(graph_result_quota(20, 0), 6);
        assert_eq!(graph_result_quota(20, 10), 5);
        assert_eq!(graph_result_quota(20, 20), 3);
        assert_eq!(graph_result_quota(10, 100), 2);
    }

    #[test]
    fn vector_only_materialization_uses_chunk_snippet_and_any_wiki_subdir() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/custom/deep-page.md",
            "---\ntitle: Deep Page\n---\n\n# Deep Page\n\nThe literal query is absent here.",
        );
        let vector_results = vec![PageVectorResult {
            id: "custom/deep-page".to_string(),
            score: 0.91,
            chunk_text: "A semantic chunk explains the actual reason for retrieval.".to_string(),
            heading_path: "Section > Detail".to_string(),
        }];
        let mut results = Vec::new();
        let pages = BTreeMap::from([(
            "custom/deep-page".to_string(),
            "wiki/custom/deep-page.md".to_string(),
        )]);

        materialize_vector_only_results(
            &vector_results,
            &pages,
            &BTreeMap::new(),
            &root.to_string_lossy(),
            &mut results,
            false,
        );

        assert_eq!(results.len(), 1);
        assert_eq!(results[0].path, "wiki/custom/deep-page.md");
        assert_eq!(results[0].title, "Deep Page");
        assert_eq!(results[0].vector_score, Some(0.91));
        assert!(results[0].snippet.contains("Section > Detail"));
        assert!(results[0].snippet.contains("semantic chunk"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn vector_only_materialization_prefers_qualified_rows_over_legacy_rows() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/entities/topic.md",
            "# Topic\n\nCurrent content.",
        );
        let vector_results = vec![
            PageVectorResult {
                id: "topic".to_string(),
                score: 0.99,
                chunk_text: "Stale legacy chunk".to_string(),
                heading_path: String::new(),
            },
            PageVectorResult {
                id: "entities/topic".to_string(),
                score: 0.82,
                chunk_text: "Current qualified chunk".to_string(),
                heading_path: String::new(),
            },
        ];
        let qualified = BTreeMap::from([(
            "entities/topic".to_string(),
            "wiki/entities/topic.md".to_string(),
        )]);
        let legacy = BTreeMap::from([("topic".to_string(), "wiki/entities/topic.md".to_string())]);
        let mut results = Vec::new();

        materialize_vector_only_results(
            &vector_results,
            &qualified,
            &legacy,
            &root.to_string_lossy(),
            &mut results,
            false,
        );

        assert_eq!(results.len(), 1);
        assert_eq!(results[0].vector_score, Some(0.82));
        assert!(results[0].snippet.contains("Current qualified chunk"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn vector_snippet_empty_chunk_does_not_echo_query() {
        let vector = PageVectorResult {
            id: "empty".to_string(),
            score: 0.5,
            chunk_text: "  ".to_string(),
            heading_path: "Heading".to_string(),
        };

        assert_eq!(build_vector_snippet(&vector), "");
    }

    #[tokio::test]
    async fn keyword_search_prefers_filename_exact_match() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/attention.md",
            "---\ntitle: Attention\n---\n\n# Attention\n\nbody about attention.",
        );
        write_page(
            &root,
            "wiki/concepts/random.md",
            "---\ntitle: Random\n---\n\n# Random\n\nattention is mentioned briefly.",
        );

        let out = search_project_inner(
            root.to_string_lossy().to_string(),
            "attention".into(),
            20,
            false,
            None,
            None,
        )
        .await
        .unwrap();

        assert_eq!(out.mode, "keyword");
        assert_eq!(out.results[0].title, "Attention");
        assert!(out.results[0].title_match);
        assert!(out.results[0].score > 1e17);
        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn keyword_search_always_blends_available_graph_neighbors() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/agent.md",
            "---\ntitle: Agent Runtime\n---\n\n# Agent Runtime\n\nagent runtime details. [[Tool Registry]]",
        );
        write_page(
            &root,
            "wiki/concepts/tool-registry.md",
            "---\ntitle: Tool Registry\n---\n\n# Tool Registry\n\nDefines callable tools.",
        );
        write_page(
            &root,
            "wiki/concepts/unrelated.md",
            "---\ntitle: Unrelated\n---\n\n# Unrelated\n\nNo graph connection.",
        );

        let out = search_project_inner(
            root.to_string_lossy().to_string(),
            "agent runtime".into(),
            10,
            false,
            None,
            None,
        )
        .await
        .unwrap();

        assert_eq!(out.mode, "hybrid");
        assert_eq!(out.graph_hits, 1);
        assert!(
            out.results
                .iter()
                .any(|result| result.title == "Agent Runtime")
        );
        assert!(out.results.iter().any(|result| {
            result.title == "Tool Registry"
                && result.snippet.contains("Graph neighbor")
                && result.graph_related_to == vec!["Agent Runtime"]
        }));
        assert!(!out.results.iter().any(|result| result.title == "Unrelated"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn page_links_resolve_outgoing_backlinks_and_missing_targets() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/Alpha.md",
            "---\ntitle: Alpha\n---\n# Alpha\n\n[[Beta|label]], [[Alpha]], [[Title Only]], and [[Missing Page]].",
        );
        write_page(
            &root,
            "wiki/concepts/Beta.md",
            "---\ntitle: Beta\n---\n# Beta\n\nBeta details.",
        );
        write_page(
            &root,
            "wiki/concepts/different-filename.md",
            "---\ntitle: Title Only\n---\n# Title Only\n",
        );
        write_page(
            &root,
            "wiki/concepts/gamma.md",
            "---\ntitle: Gamma\n---\n# Gamma\n\nGamma references [[Alpha]] here.",
        );

        let links = get_page_links_inner(
            root.to_str().unwrap(),
            root.join("wiki/concepts/Alpha.md").to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(links.outgoing.len(), 1);
        assert_eq!(links.outgoing[0].title, "Beta");
        assert_eq!(links.backlinks.len(), 1);
        assert_eq!(links.backlinks[0].title, "Gamma");
        assert!(
            links.backlinks[0]
                .snippet
                .as_deref()
                .unwrap()
                .contains("Alpha")
        );
        assert_eq!(links.missing.len(), 2);
        assert!(
            links
                .missing
                .iter()
                .any(|entry| entry.title == "Missing Page")
        );
        assert!(
            links
                .missing
                .iter()
                .any(|entry| entry.title == "Title Only")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn page_links_require_markdown_input_and_exact_reader_paths() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/current.md",
            "[[wiki/concepts/target.md]] [[target#section]] [[concepts/target]] [[./concepts/target#part|label]]",
        );
        write_page(&root, "wiki/concepts/target.md", "# Target");
        write_page(&root, "wiki/concepts/not-markdown.txt", "text");

        let links = get_page_links_inner(
            root.to_str().unwrap(),
            root.join("wiki/concepts/current.md").to_str().unwrap(),
        )
        .unwrap();
        assert_eq!(links.outgoing.len(), 1);
        assert_eq!(
            links.outgoing[0].path.as_deref(),
            Some("wiki/concepts/target.md")
        );
        assert!(links.missing.is_empty());

        let error = get_page_links_inner(
            root.to_str().unwrap(),
            root.join("wiki/concepts/not-markdown.txt")
                .to_str()
                .unwrap(),
        )
        .unwrap_err();
        assert!(error.contains("Markdown"));
        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn keyword_search_handles_cjk_word_segmented_queries() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/tacit.md",
            "---\ntitle: 默会知识\n---\n\n# 默会知识\n\n默会知识强调难以言明的实践经验。",
        );

        let out = search_project_inner(
            root.to_string_lossy().to_string(),
            "默会知识".into(),
            20,
            false,
            None,
            None,
        )
        .await
        .unwrap();

        assert_eq!(out.results[0].title, "默会知识");
        assert!(out.results[0].snippet.contains("默会知识"));
        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn keyword_search_prefers_pages_matching_more_query_tokens() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/both.md",
            "---\ntitle: Both\n---\n\n# Both\n\nThe vector database appears together.",
        );
        write_page(
            &root,
            "wiki/concepts/one-token.md",
            "---\ntitle: One Token\n---\n\n# One Token\n\ndatabase appears later.",
        );

        let out = search_project_inner(
            root.to_string_lossy().to_string(),
            "vector database".into(),
            20,
            false,
            None,
            None,
        )
        .await
        .unwrap();

        assert_eq!(out.results[0].title, "Both");
        // OR semantics: the single-token page is still recalled, just behind.
        assert!(out.results.iter().any(|result| result.title == "One Token"));
        let _ = fs::remove_dir_all(root);
    }

    #[tokio::test]
    async fn keyword_search_drops_pages_deleted_since_last_search() {
        let root = tmp_project();
        write_page(
            &root,
            "wiki/concepts/transient.md",
            "---\ntitle: Transient\n---\n\n# Transient\n\nrebuild-marker content here.",
        );
        let first = search_project_inner(
            root.to_string_lossy().to_string(),
            "rebuild-marker".into(),
            20,
            false,
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(first.results.len(), 1);

        fs::remove_file(root.join("wiki/concepts/transient.md")).unwrap();
        let second = search_project_inner(
            root.to_string_lossy().to_string(),
            "rebuild-marker".into(),
            20,
            false,
            None,
            None,
        )
        .await
        .unwrap();
        assert!(second.results.is_empty());
        assert_eq!(second.token_hits, 0);
        let _ = fs::remove_dir_all(root);
    }
    #[test]
    fn parses_openai_batch_vectors_in_input_order() {
        let response = json!({
            "data": [
                { "index": 1, "embedding": [2.0, 2.5] },
                { "index": 0, "embedding": [1.0, 1.5] }
            ]
        });
        let vectors = parse_embedding_batch_values(&response, 2).unwrap();
        assert_eq!(vectors, vec![vec![1.0, 1.5], vec![2.0, 2.5]]);
    }

    #[test]
    fn rejects_duplicate_openai_batch_indexes() {
        let response = json!({
            "data": [
                { "index": 0, "embedding": [1.0] },
                { "index": 0, "embedding": [2.0] }
            ]
        });
        assert!(
            parse_embedding_batch_values(&response, 2)
                .unwrap_err()
                .contains("duplicate")
        );
    }

    fn openai_embedding_config(endpoint: &str) -> SearchEmbeddingConfig {
        SearchEmbeddingConfig {
            enabled: true,
            endpoint: endpoint.to_string(),
            api_key: String::new(),
            model: "test-embedding".to_string(),
            output_dimensionality: None,
            extra_headers: None,
            max_chunk_chars: None,
            overlap_chunk_chars: None,
            batch_size: None,
            request_timeout_secs: None,
        }
    }

    #[test]
    fn embedding_limits_respect_endpoint_defaults_and_explicit_values() {
        let local = openai_embedding_config("http://localhost:11434/v1/embeddings");
        assert_eq!(embedding_batch_size(&local), 8);
        assert_eq!(embedding_request_timeout_secs(&local), 60);

        let cloud = openai_embedding_config("https://api.example.com/v1/embeddings");
        assert_eq!(embedding_batch_size(&cloud), 64);
        assert_eq!(embedding_request_timeout_secs(&cloud), 8);

        let custom = SearchEmbeddingConfig {
            batch_size: Some(2),
            request_timeout_secs: Some(45),
            ..cloud
        };
        assert_eq!(embedding_batch_size(&custom), 2);
        assert_eq!(embedding_request_timeout_secs(&custom), 45);

        let clamped = SearchEmbeddingConfig {
            batch_size: Some(0),
            request_timeout_secs: Some(0),
            ..custom
        };
        assert_eq!(embedding_batch_size(&clamped), 1);
        assert_eq!(embedding_request_timeout_secs(&clamped), 1);
    }

    #[tokio::test]
    async fn timed_out_batches_split_without_dropping_or_reordering_inputs() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            for request_index in 0..3 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buffer = [0_u8; 8192];
                let count = stream.read(&mut buffer).await.unwrap();
                let request = String::from_utf8_lossy(&buffer[..count]).to_string();
                if request_index == 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(1_100)).await;
                }
                let value = if request.contains("\"two\"") {
                    2.0
                } else {
                    1.0
                };
                let body = format!("{{\"data\":[{{\"index\":0,\"embedding\":[{value}]}}]}}");
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });

        let mut config = openai_embedding_config(&format!("http://{address}/v1/embeddings"));
        config.batch_size = Some(2);
        config.request_timeout_secs = Some(1);
        let vectors = fetch_embedding_batch(&["one".to_string(), "two".to_string()], &config)
        .await
            .unwrap();
        assert_eq!(vectors, vec![vec![1.0], vec![2.0]]);
        server.await.unwrap();
    }
}
