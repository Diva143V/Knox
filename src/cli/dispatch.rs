//! Knox command dispatch logic.

use anyhow::Context;

use crate::cli::args::{
    AskArgs, BrokerArgs, BrokerSubcommand, CheckArgs, Commands, DoctorArgs, ExplainArgs,
    ExportArgs, ExportSubcommand, HookAction, HookArgs, ImportArgs, ImportSubcommand, IngestArgs,
    InitArgs, KnoxCli, MetricsArgs, MigrationAction, MigrationArgs, ModelArgs, ModelSubcommand,
    PathArgs, PeopleArgs, PeopleSubcommand, QueryArgs, ScanArgs, StatusArgs, TraceArgs, UpdateArgs,
};
use crate::commands::{
    cmd_ask_from_value, cmd_check_from_value, cmd_doctor, cmd_explain, cmd_export,
    cmd_hook_install, cmd_hook_uninstall, cmd_ingest, cmd_init, cmd_metrics, cmd_query, cmd_scan,
    cmd_status, cmd_trace_from_value, export_to_file, format_ask_response, format_doctor_report,
    format_explain_result, format_ingest_report, format_metrics_report, format_query_results_json,
    format_query_results_table, format_scan_report, format_status_json, format_status_report,
    import_from_file, migration_apply, migration_check, migration_consolidate, migration_restore,
    migration_split,
};
use crate::core::config::KnoxConfig;
use crate::open_knox_db;
use crate::storage::db::KnoxDb;

/// Opens the Knox SQLite database with user-friendly error context.
pub fn open_db(config: &KnoxConfig) -> anyhow::Result<KnoxDb> {
    let db_path = config.resolve_db_path();
    open_knox_db(&db_path).with_context(|| {
        format!(
            "Failed to open database at {}. Run 'knox init' to initialize your workspace.",
            db_path.display()
        )
    })
}

/// Dispatches parsed CLI commands to their respective command implementations.
pub fn dispatch(cli: KnoxCli, config: &KnoxConfig) -> anyhow::Result<()> {
    match cli.command {
        Some(Commands::Gui) | None => print_welcome_guide(config),
        Some(Commands::Init(args)) => handle_init(args, config),
        Some(Commands::Ingest(args)) => handle_ingest(args, &open_db(config)?),
        Some(Commands::Query(args)) => handle_query(args, &open_db(config)?),
        Some(Commands::Status(args)) => handle_status(args, &open_db(config)?),
        Some(Commands::Scan(args)) => handle_scan(args, &open_db(config)?),
        Some(Commands::Hook(args)) => handle_hook(args, config),
        Some(Commands::Migrate(args)) => handle_migrate(args, config),
        Some(Commands::Export(args)) => {
            if let Some(ExportSubcommand::Decisions {
                repo,
                project,
                profile: Some(profile),
            }) = args.action
            {
                handle_export_decisions_profile(&repo, project.as_deref(), &profile)
            } else {
                handle_export(args, &open_db(config)?)
            }
        }
        Some(Commands::Import(args)) => handle_import(args, &open_db(config)?),
        Some(Commands::Doctor(args)) => handle_doctor(args, &open_db(config)?),
        Some(Commands::Metrics(args)) => handle_metrics(args, &open_db(config)?),
        Some(Commands::Model(args)) => handle_model(args, config),
        Some(Commands::Ask(args)) => handle_ask(args, &open_db(config)?),
        Some(Commands::Check(args)) => handle_check(args, &open_db(config)?),
        Some(Commands::Trace(args)) => handle_trace(args, &open_db(config)?),
        Some(Commands::Explain(args)) => handle_explain(args, &open_db(config)?),
        Some(Commands::Path(args)) => handle_path(args, &open_db(config)?),
        Some(Commands::Update(args)) => handle_update(args, &open_db(config)?),
        Some(Commands::Broker(args)) => handle_broker(args),
        Some(Commands::People(args)) => handle_people(args),
        Some(Commands::Serve(_args)) => handle_serve(config),
    }
}

pub fn handle_doctor(args: DoctorArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let report = cmd_doctor(db, args.project.as_deref())?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        println!("{}", format_doctor_report(&report));
    }
    Ok(())
}

pub fn handle_metrics(args: MetricsArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let report = cmd_metrics(db, args.project.as_deref(), args.calibration)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        println!("{}", format_metrics_report(&report));
    }
    Ok(())
}

pub fn handle_model(args: ModelArgs, config: &KnoxConfig) -> anyhow::Result<()> {
    match args.action {
        Some(ModelSubcommand::Test { query }) => {
            crate::commands::cmd_model_test(config, &query)?;
        }
        Some(ModelSubcommand::Status) | None => {
            crate::commands::cmd_model_status(config)?;
        }
    }
    Ok(())
}

pub fn handle_ask(args: AskArgs, db: &KnoxDb) -> anyhow::Result<()> {
    // If project is not explicitly passed, attempt resolving project from current directory "."
    let project_arg = match args.project {
        Some(p) => Some(p),
        None => {
            if let Ok(Some(proj)) = crate::git::resolve_project_identifier(db, ".") {
                Some(proj)
            } else {
                None
            }
        }
    };
    let params = serde_json::json!({
        "question": args.question,
        "project": project_arg,
        "file_path": args.file,
        "strict_citations": args.strict,
    });
    let res = cmd_ask_from_value(db, params).context("Failed to execute knox ask")?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&res)?);
    } else {
        print!("{}", format_ask_response(&res));
    }
    Ok(())
}

pub fn handle_check(args: CheckArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let mut params = serde_json::json!({
        "files": args.files,
        "budget": args.budget,
        "strict": args.strict,
        "format": if args.json { "json" } else { "markdown" },
    });
    if let Some(intent) = args.intent {
        params["intent"] = serde_json::json!(intent);
    }
    if let Some(project) = args.project {
        params["project"] = serde_json::json!(project);
    }
    let res = cmd_check_from_value(db, params).context("Failed to execute knox check")?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&res)?);
    } else if !res.markdown.is_empty() {
        println!("{}", res.markdown);
    } else {
        println!("{}", serde_json::to_string_pretty(&res)?);
    }
    Ok(())
}

pub fn handle_trace(args: TraceArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let mut params = serde_json::json!({
        "depth": args.depth,
        "max_nodes": args.max_nodes,
        "direction": args.direction,
        "budget": args.budget,
        "format": if args.json { "json" } else { "markdown" },
    });
    if let Some(from) = args.from {
        params["from"] = serde_json::json!(from);
    }
    if let Some(to) = args.to {
        params["to"] = serde_json::json!(to);
    }
    if let Some(file) = args.file {
        params["file_path"] = serde_json::json!(file);
    }
    let res = cmd_trace_from_value(db, params).context("Failed to execute knox trace")?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&res)?);
    } else if !res.markdown.is_empty() {
        println!("{}", res.markdown);
    } else {
        println!("{}", serde_json::to_string_pretty(&res)?);
    }
    Ok(())
}

pub fn handle_explain(args: ExplainArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let res =
        cmd_explain(db, &args.target, args.max_nodes).context("Failed to execute knox explain")?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&res)?);
    } else {
        print!("{}", format_explain_result(&res));
    }
    Ok(())
}

pub fn handle_path(args: PathArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let params = serde_json::json!({
        "from": args.from,
        "to": args.to,
        "depth": args.depth,
        "max_nodes": args.max_nodes,
        "budget": args.budget,
        "format": if args.json { "json" } else { "markdown" },
    });
    let res = cmd_trace_from_value(db, params).context("Failed to execute knox path")?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&res)?);
    } else if !res.markdown.is_empty() {
        println!("{}", res.markdown);
    } else {
        println!("{}", serde_json::to_string_pretty(&res)?);
    }
    Ok(())
}

pub fn handle_migrate(args: MigrationArgs, config: &KnoxConfig) -> anyhow::Result<()> {
    let path = args.db.unwrap_or_else(|| config.resolve_db_path());
    match args.action {
        MigrationAction::Check => println!(
            "{}",
            serde_json::to_string_pretty(&migration_check(&path)?)?
        ),
        MigrationAction::Apply => {
            let (report, backup) = migration_apply(&path)?;
            println!(
                "Migration applied. Backup: {}\n{}",
                backup.display(),
                serde_json::to_string_pretty(&report)?
            );
        }
        MigrationAction::Restore => println!("Restored {}", migration_restore(&path)?.display()),
        MigrationAction::Split { output } => {
            for created in migration_split(&path, &output)? {
                println!("{}", created.display());
            }
        }
        MigrationAction::Consolidate { path: source_path } => {
            let target_db = open_knox_db(&path)?;
            let report = migration_consolidate(&target_db, &source_path)?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
        MigrationAction::Relate { profile } => {
            let profile_paths = crate::core::profile::ProfilePaths::resolve(
                crate::core::profile::ProfileId::sanitize(&profile),
            );
            let report =
                crate::commands::profile_sync::migrate_sqlite_to_relate(&path, &profile_paths)?;
            println!("{}", serde_json::to_string_pretty(&report)?);
        }
    }
    Ok(())
}

pub fn handle_init(args: InitArgs, config: &KnoxConfig) -> anyhow::Result<()> {
    cmd_init(&args.path, config)
        .with_context(|| format!("Failed to initialize workspace at {}", args.path.display()))?;
    // Registry failures must never make a successful init look broken.
    if let Err(err) = crate::commands::register_workspace(&args.path) {
        eprintln!("warning: could not update the Knox project registry: {err}");
    }
    println!("Initialized Knox workspace at {}", args.path.display());
    Ok(())
}

fn handle_export_decisions_profile(
    repo: &std::path::Path,
    project: Option<&str>,
    profile: &str,
) -> anyhow::Result<()> {
    let profile_paths = crate::core::profile::ProfilePaths::resolve(
        crate::core::profile::ProfileId::sanitize(profile),
    );
    let count = crate::commands::profile_sync::export_shared_decisions_from_relate(
        repo,
        &profile_paths,
        project,
    )?;
    println!(
        "Exported {} shared decisions from profile '{}' to {}",
        count,
        profile,
        repo.join(".knox/shared-decisions.jsonl").display()
    );
    Ok(())
}

pub fn handle_export(args: ExportArgs, db: &KnoxDb) -> anyhow::Result<()> {
    if let Some(ExportSubcommand::Decisions {
        repo,
        project,
        profile,
    }) = args.action
    {
        if let Some(profile) = profile {
            return handle_export_decisions_profile(&repo, project.as_deref(), &profile);
        }
        let mut all_actions = Vec::new();
        let mut cursor = None;
        loop {
            let filter = crate::core::types::QueryFilter {
                project: project.clone(),
                limit: 1000,
                cursor,
                ..Default::default()
            };
            let res = crate::storage::queries::query_actions(db, &filter)?;
            if res.results.is_empty() {
                break;
            }
            all_actions.extend(res.results);
            if res.next.is_none() {
                break;
            }
            cursor = res.next;
        }
        let count =
            crate::commands::profile_sync::export_shared_decisions_jsonl(&repo, &all_actions)?;
        println!(
            "Exported {} shared decisions to {}",
            count,
            repo.join(".knox/shared-decisions.jsonl").display()
        );
        return Ok(());
    }
    match args.output {
        Some(path) => {
            let report = export_to_file(db, args.project.as_deref(), &path)
                .with_context(|| format!("Failed to export to {}", path.display()))?;
            println!(
                "Exported {} projects, {} sessions, {} actions to {}",
                report.projects,
                report.sessions,
                report.actions,
                path.display()
            );
        }
        None => {
            let stdout = std::io::stdout();
            let mut lock = stdout.lock();
            let report = cmd_export(db, args.project.as_deref(), &mut lock)
                .context("Failed to export project memory")?;
            eprintln!(
                "Exported {} projects, {} sessions, {} actions",
                report.projects, report.sessions, report.actions
            );
        }
    }
    Ok(())
}

pub fn handle_import(args: ImportArgs, db: &KnoxDb) -> anyhow::Result<()> {
    if let Some(action) = args.action {
        match action {
            ImportSubcommand::Graphify {
                path,
                project,
                profile,
                run,
                repo,
                force,
                no_cluster,
            } => {
                let profile_paths = crate::core::profile::ProfilePaths::resolve(
                    crate::core::profile::ProfileId::sanitize(&profile),
                );
                profile_paths.ensure_dirs()?;
                let adapter = crate::broker::BrokeredRelateStore::open(profile_paths.clone())?;
                if run {
                    let lock_path = profile_paths.telemetry_dir.join("graphify_import.lock");
                    let prev = crate::storage::store::KnoxStore::active_code_keys(&adapter)?;
                    match crate::commands::import::run_and_import_graphify(
                        &adapter,
                        crate::commands::import::GraphifyRunOpts {
                            repo_root: &repo,
                            project: &project,
                            previous_keys: &prev,
                            lock_path: &lock_path,
                            debounce: std::time::Duration::from_secs(2),
                            force,
                            no_cluster,
                        },
                    )? {
                        Some(receipt) => println!("{}", serde_json::to_string_pretty(&receipt)?),
                        None => println!("Skipped graphify update (debounce active)"),
                    }
                } else {
                    let prev = crate::storage::store::KnoxStore::active_code_keys(&adapter)?;
                    let receipt = crate::commands::import::import_graphify_file(
                        &adapter, &path, &project, &prev,
                    )?;
                    println!("{}", serde_json::to_string_pretty(&receipt)?);
                }
                return Ok(());
            }
            ImportSubcommand::Decisions {
                repo,
                profile,
                actor,
            } => {
                let profile_paths = crate::core::profile::ProfilePaths::resolve(
                    crate::core::profile::ProfileId::sanitize(&profile),
                );
                profile_paths.ensure_dirs()?;
                let adapter = crate::broker::BrokeredRelateStore::open(profile_paths)?;
                let count = crate::commands::profile_sync::import_shared_decisions_jsonl(
                    &repo, &adapter, &actor,
                )?;
                println!("Imported {} shared decisions", count);
                return Ok(());
            }
        }
    }
    let input = args
        .input
        .ok_or_else(|| anyhow::anyhow!("Missing JSONL input path. Use `knox import <file>` or a subcommand (`graphify`, `decisions`)."))?;
    let report = import_from_file(db, &input)
        .with_context(|| format!("Failed to import {}", input.display()))?;
    println!(
        "Imported {} projects, {} sessions, {} actions ({} already present)",
        report.projects, report.sessions, report.actions, report.skipped
    );
    Ok(())
}

pub fn handle_ingest(args: IngestArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let report = cmd_ingest(&args.transcript_path, db, args.explain).with_context(|| {
        format!(
            "Failed to ingest transcript {}",
            args.transcript_path.display()
        )
    })?;
    println!("{}", format_ingest_report(&report));
    Ok(())
}

pub fn handle_scan(args: ScanArgs, db: &KnoxDb) -> anyhow::Result<()> {
    if args.code {
        let project_name = args
            .project
            .canonicalize()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .unwrap_or_else(|| "default".to_string());
        let profile_id = crate::core::profile::ProfileId::from_repo(&args.project, None);
        let paths = crate::core::profile::ProfilePaths::resolve(profile_id);
        paths.ensure_dirs()?;
        let lock_path = paths.telemetry_dir.join("code_scan.lock");
        let Some(_guard) = crate::commands::import::HookDebounceGuard::try_acquire(
            &lock_path,
            std::time::Duration::from_secs(2),
        )?
        else {
            println!("Skipped code scan (debounce active)");
            return Ok(());
        };
        let store = crate::broker::BrokeredRelateStore::open(paths)?;
        let prev = crate::storage::store::KnoxStore::active_code_keys(&store)?;
        let receipt = crate::commands::import::scan_code_repo(
            &store,
            &args.project,
            &project_name,
            &prev,
            args.cluster,
        )?;
        println!(
            "Code scan complete: {} nodes, {} edges, {} extracted bridge edges, {} inferred bridge edges, {} soft-invalidated",
            receipt.nodes_upserted,
            receipt.edges_upserted,
            receipt.bridge_edges_extracted,
            receipt.bridge_edges_inferred,
            receipt.soft_invalidated
        );
        return Ok(());
    }
    let report = cmd_scan(&args.project, db).with_context(|| {
        format!(
            "Failed to scan staged git files in {}",
            args.project.display()
        )
    })?;
    println!("{}", format_scan_report(&report));
    Ok(())
}

pub fn handle_serve(config: &KnoxConfig) -> anyhow::Result<()> {
    let db = open_db(config)?;
    let rt = tokio::runtime::Runtime::new()
        .context("Failed to initialize Tokio runtime for MCP server")?;
    rt.block_on(crate::mcp::run_mcp_server(db))
        .context("MCP server terminated with error")
}

pub fn handle_query(args: QueryArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let result = cmd_query(
        &args.pattern,
        db,
        None,
        args.project,
        args.file,
        Some(args.limit),
    )
    .with_context(|| format!("Query failed for pattern '{}'", args.pattern))?;

    if args.json {
        let json_text = format_query_results_json(&result)?;
        println!("{}", json_text);
    } else {
        println!("{}", format_query_results_table(&result));
    }
    Ok(())
}

pub fn handle_status(args: StatusArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let report = cmd_status(db).context("Failed to generate status report")?;

    if args.json {
        let json_text = format_status_json(&report)?;
        println!("{}", json_text);
    } else {
        println!("{}", format_status_report(&report));
    }
    Ok(())
}

pub fn handle_hook(args: HookArgs, config: &KnoxConfig) -> anyhow::Result<()> {
    match args.action {
        HookAction::Install => {
            cmd_hook_install(&args.project).with_context(|| {
                format!("Failed to install git hooks in {}", args.project.display())
            })?;
            println!("Installed Knox git hooks in {}", args.project.display());
        }
        HookAction::Uninstall => {
            cmd_hook_uninstall(&args.project).with_context(|| {
                format!(
                    "Failed to uninstall git hooks from {}",
                    args.project.display()
                )
            })?;
            println!("Uninstalled Knox git hooks from {}", args.project.display());
        }
        HookAction::RecordCommit => {
            let db = open_db(config)?;
            if let Some(id) = crate::commands::hook::cmd_hook_record_commit(
                &args.project,
                &db,
                args.message_file.as_deref(),
                args.message.as_deref(),
            )
            .with_context(|| format!("Failed to record commit in {}", args.project.display()))?
            {
                println!("Recorded commit into action {}", id);
            }
        }
    }
    Ok(())
}

pub fn handle_update(args: UpdateArgs, db: &KnoxDb) -> anyhow::Result<()> {
    let report = crate::commands::cmd_update(
        db,
        args.path.as_deref(),
        args.project.as_deref(),
        args.discover,
    )?;

    if args.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        println!("{}", crate::commands::format_update_report_table(&report));
    }
    Ok(())
}

pub fn handle_broker(args: BrokerArgs) -> anyhow::Result<()> {
    match args.action {
        BrokerSubcommand::Start {
            profile,
            idle_timeout_secs,
        } => {
            crate::commands::broker::run_broker_start(&profile, idle_timeout_secs)?;
        }
        BrokerSubcommand::Status { profile } => {
            let resp = crate::commands::broker::run_broker_status(&profile)?;
            println!("{}", serde_json::to_string_pretty(&resp)?);
        }
        BrokerSubcommand::Stop { profile } => {
            let resp = crate::commands::broker::run_broker_stop(&profile)?;
            println!("{}", serde_json::to_string_pretty(&resp)?);
        }
    }
    Ok(())
}

pub fn handle_people(args: PeopleArgs) -> anyhow::Result<()> {
    use crate::core::profile::{PeopleRegistry, Role};

    let normalize_id = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.starts_with("local:") {
            trimmed.to_string()
        } else {
            format!("local:{}", trimmed.to_ascii_lowercase())
        }
    };

    let mut registry = PeopleRegistry::load_default()?;
    match args.action {
        PeopleSubcommand::List { json } => {
            if json {
                println!("{}", serde_json::to_string_pretty(&registry)?);
            } else if registry.people.is_empty() {
                println!(
                    "No local people configured. Use `knox people add <handle>` or `knox people import-env`."
                );
            } else {
                let active_id = registry.active_person().map(|p| p.id.as_str());
                for p in &registry.people {
                    let marker = if Some(p.id.as_str()) == active_id {
                        "*"
                    } else {
                        " "
                    };
                    let email = p.email.as_deref().unwrap_or("-");
                    println!(
                        "{marker} {} ({}) [{}] <{}> teams=[{}]",
                        p.id,
                        p.display_name,
                        p.role.as_str(),
                        email,
                        p.teams.join(", ")
                    );
                }
            }
        }
        PeopleSubcommand::Add {
            handle,
            name,
            email,
            role,
            teams,
            color,
            json,
        } => {
            let parsed_role = Role::parse_strict(&role).ok_or_else(|| {
                anyhow::anyhow!(
                    "Invalid role '{}'. Expected one of: viewer, member, admin.",
                    role
                )
            })?;
            let team_list: Vec<String> = teams
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect();
            let display_name = name.unwrap_or_else(|| handle.clone());
            let person =
                registry.add_person(handle, display_name, email, parsed_role, team_list, color);
            registry.save_default()?;
            if json {
                println!("{}", serde_json::to_string_pretty(&person)?);
            } else {
                println!(
                    "Saved {} ({}) [{}]",
                    person.id,
                    person.display_name,
                    person.role.as_str()
                );
            }
        }
        PeopleSubcommand::Use { id, json } => {
            let target = normalize_id(&id);
            if !registry.set_active(&target) {
                anyhow::bail!("Person '{}' not found in people registry.", target);
            }
            registry.save_default()?;
            if json {
                println!("{}", serde_json::to_string_pretty(&registry)?);
            } else {
                println!("Active identity set to {target}");
            }
        }
        PeopleSubcommand::Remove { id, json } => {
            let target = normalize_id(&id);
            if !registry.remove_person(&target) {
                anyhow::bail!("Person '{}' not found in people registry.", target);
            }
            registry.save_default()?;
            if json {
                println!("{}", serde_json::to_string_pretty(&registry)?);
            } else {
                println!("Removed {target}");
            }
        }
        PeopleSubcommand::ImportEnv { json } => {
            let person = registry.import_from_env();
            registry.save_default()?;
            if json {
                println!("{}", serde_json::to_string_pretty(&person)?);
            } else {
                println!(
                    "Imported {} ({}) from environment",
                    person.id, person.display_name
                );
            }
        }
    }
    Ok(())
}

/// Prints a friendly introductory guide when Knox is executed without subcommands.
pub fn print_welcome_guide(config: &KnoxConfig) -> anyhow::Result<()> {
    println!(
        "Knox 🛡️ v{} — Knowledge Graph for AI-Assisted Development",
        env!("CARGO_PKG_VERSION")
    );
    println!("=======================================================\n");
    println!("Knox is a Command-Line Interface (CLI), Desktop App, and MCP server.\n");

    let db_path = config.resolve_db_path();
    if db_path.exists()
        && let Ok(db) = open_knox_db(&db_path)
        && let Ok(report) = crate::commands::cmd_status(&db)
    {
        println!("Current Database Status ({}):", db_path.display());
        println!("  • Total Actions:    {}", report.total_actions);
        println!("  • Total Sessions:   {}", report.total_sessions);
        println!("  • Projects Tracked: {}", report.projects_tracked);
        println!();
    }

    println!("Common Commands (run from terminal):");
    println!("  knox.exe gui                 Launch interactive Knox Desktop application");
    println!("  knox.exe init .              Initialize Knox in current project workspace");
    println!("  knox.exe status              Display knowledge graph metrics and stats");
    println!("  knox.exe query <PATTERN>     Query actions/decisions by file, tag, or keyword");
    println!("  knox.exe scan                Detect unrecorded human edits in staged git changes");
    println!("  knox.exe hook install        Install automatic git pre-commit hook");
    println!("  knox.exe serve --stdio       Start MCP server for Cursor, Claude, Antigravity\n");
    println!("For full documentation and all options, run: knox.exe --help");

    Ok(())
}
