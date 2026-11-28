mod exit_code;
mod output;

use std::path::PathBuf;
use std::process;

use anyhow::Context;
use clap::{Parser, Subcommand};
use jin_core::dto::Envelope;
use jin_core::ops::api;
use jin_core::{Config, JinError};

use exit_code::ExitCode;

// ──────────────────────────────────────────────────────────────
// CLI grammar (S3)
// ──────────────────────────────────────────────────────────────

#[derive(Parser)]
#[command(name = "jin", about = "Sovereign notes + tasks + calendar", version)]
struct Cli {
    /// Emit machine-readable JSON (versioned DTO envelope).
    #[arg(long, global = true)]
    json: bool,

    /// Override the jin root directory (default: current directory).
    #[arg(long, global = true)]
    root: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Initialize a new jin root.
    Init {
        /// Target directory (defaults to current dir).
        #[arg(long)]
        root: Option<PathBuf>,
        /// Create a portable workspace suitable for a synchronized folder.
        #[arg(long)]
        portable: bool,
    },

    /// Manage notes.
    Note {
        #[command(subcommand)]
        action: NoteAction,
    },

    /// Manage tasks.
    Task {
        #[command(subcommand)]
        action: TaskAction,
    },

    /// Manage events.
    Event {
        #[command(subcommand)]
        action: EventAction,
    },

    /// Create a typed edge between two objects.
    Link {
        source: String,
        target: String,
        #[arg(long = "type")]
        edge_type: String,
    },

    /// Attach a note to a target (sugar for link with default edge type).
    Attach {
        note: String,
        target: String,
        #[arg(long)]
        kind: Option<String>,
    },

    /// Promote a task to an event.
    Promote {
        task: String,
        /// When to schedule the event: ISO 8601 datetime, e.g. 2026-07-01T14:00:00
        #[arg(long)]
        when: String,
        /// IANA timezone, e.g. America/New_York. Omit for floating (wall-time only).
        #[arg(long)]
        tz: Option<String>,
        /// Immutable Google account id for an explicit publication route.
        #[arg(long, requires = "calendar_id")]
        account_id: Option<String>,
        /// Immutable Google calendar id for an explicit publication route.
        #[arg(long, requires = "account_id")]
        calendar_id: Option<String>,
        /// Keep the promoted event only in Jin even when Google routes exist.
        #[arg(long, conflicts_with_all = ["account_id", "calendar_id"])]
        jin_only: bool,
    },

    /// Show today's agenda (or a specific date with --date).
    Today {
        /// Show the agenda for this date (YYYY-MM-DD).
        /// Defaults to today in the display_tz configured in .jin/config.toml.
        #[arg(long)]
        date: Option<String>,
    },

    /// Sync with Google Calendar (stub — M2).
    Sync,

    /// Export canonical files to a destination directory.
    Export {
        dest: PathBuf,
        /// Overwrite an existing non-empty destination.
        /// By default, jin refuses to export into a non-empty directory.
        #[arg(long)]
        force: bool,
    },

    /// Verify and import a portable Jin export, then rebuild its derived index.
    Import {
        source: PathBuf,
        dest: PathBuf,
        /// Replace only existing Jin-owned canonical paths in destination.
        #[arg(long)]
        force: bool,
    },

    /// Rebuild the local derived index from complete canonical files.
    Refresh,

    /// List device-local immutable copies of an object's canonical content.
    /// This command never replaces the current workspace file.
    History {
        #[arg(value_parser = ["note", "task", "event", "list", "tag", "collection", "assets"])]
        kind: String,
        id: String,
    },

    /// Manage vault-managed content-addressed attachment assets.
    Asset {
        #[command(subcommand)]
        action: AssetAction,
    },

    /// Manage portable declarative Notes Collections.
    Collection {
        #[command(subcommand)]
        action: CollectionAction,
    },

    /// Quick-add a note or task.
    Capture {
        text: String,
        #[arg(long)]
        task: bool,
        #[arg(long)]
        list: Option<String>,
        #[arg(long)]
        review: bool,
        #[arg(long, requires = "review")]
        return_on: Option<String>,
    },
    /// Review captured work that still needs a decision.
    Review {
        #[command(subcommand)]
        action: ReviewAction,
    },

    /// Diagnostic: list dangling edges and index health.
    Doctor,

    /// Manage Google Calendar authentication.
    Auth {
        #[command(subcommand)]
        action: AuthAction,
    },

    /// Manage the multi-account Google Calendar registry.
    Google {
        #[command(subcommand)]
        action: GoogleAction,
    },
}

#[derive(Subcommand)]
enum ReviewAction {
    List,
    Process {
        kind: String,
        id: String,
    },
    Defer {
        kind: String,
        id: String,
        #[arg(long)]
        return_on: String,
    },
    CreateTask {
        note_id: String,
        #[arg(long)]
        expected_revision: u64,
        #[arg(long)]
        title: String,
        #[arg(long)]
        excerpt: String,
        #[arg(long)]
        list: Option<String>,
        #[arg(long)]
        operation_id: String,
    },
    AttachEvent {
        note_id: String,
        #[arg(long)]
        expected_revision: u64,
        #[arg(long)]
        event_id: String,
        #[arg(long)]
        operation_id: String,
    },
}

#[derive(Subcommand)]
enum NoteAction {
    Add {
        /// Title as positional shorthand: jin note add "My Note"
        #[arg(value_name = "TITLE", conflicts_with = "title")]
        title_pos: Option<String>,
        /// Title as named flag: --title "My Note"
        #[arg(long, conflicts_with = "title_pos")]
        title: Option<String>,
        #[arg(long, default_value = "")]
        body: String,
    },
    Edit {
        id: String,
        /// New title.
        #[arg(long)]
        title: Option<String>,
        /// Replace the note body.
        #[arg(long)]
        body: Option<String>,
        /// Add a tag (repeatable: --add-tag foo --add-tag bar).
        #[arg(long = "add-tag")]
        add_tag: Vec<String>,
        /// Remove a tag (repeatable).
        #[arg(long = "rm-tag")]
        rm_tag: Vec<String>,
        /// Full replacement strict property map as JSON (no executable syntax).
        #[arg(long)]
        properties_json: Option<String>,
        /// Refuse the edit if the Note revision has advanced.
        #[arg(long)]
        expected_revision: Option<u64>,
    },
    List {
        /// Filter by tag.
        #[arg(long)]
        tag: Option<String>,
    },
    Show {
        id: String,
    },
    Rm {
        id: String,
    },
    /// Search derived note body/property/link-label text as a literal phrase.
    Search {
        query: String,
    },
    /// Restore an immutable note snapshot as a new revision.
    Restore {
        id: String,
        revision: u64,
        #[arg(long)]
        expected_revision: Option<u64>,
    },
    /// List immutable recovery snapshots available for a Note.
    Revisions {
        id: String,
    },
}

#[derive(Subcommand)]
enum AssetAction {
    /// Copy a regular local file into the vault's content-addressed store.
    Add {
        source: PathBuf,
    },
    List,
    /// Repair missing manifest entries without deleting suspicious files.
    Repair,
}

#[derive(Subcommand)]
enum CollectionAction {
    List,
    /// Create from a versioned declarative query JSON document.
    Add {
        name: String,
        #[arg(
            long,
            default_value = "{\"version\":1,\"filter\":{\"op\":\"all\",\"clauses\":[]},\"sort\":[{\"field\":\"updated\",\"direction\":\"desc\"}]}"
        )]
        query_json: String,
    },
    /// Evaluate a portable collection against canonical notes.
    Run {
        id: String,
    },
}

#[derive(Subcommand)]
enum TaskAction {
    Add {
        /// Title as positional shorthand: jin task add "My Task"
        #[arg(value_name = "TITLE", conflicts_with = "title")]
        title_pos: Option<String>,
        /// Title as named flag: --title "My Task"
        #[arg(long, conflicts_with = "title_pos")]
        title: Option<String>,
        #[arg(long)]
        list: Option<String>,
        /// Priority: none | low | medium | high.
        #[arg(long)]
        priority: Option<String>,
        /// Due date: YYYY-MM-DD or RFC 3339 datetime with offset.
        #[arg(long)]
        due: Option<String>,
        /// S6: id of the parent task, if this is a subtask.
        #[arg(long)]
        parent: Option<String>,
        #[arg(long, value_parser = ["daily", "weekdays", "weekly", "monthly", "yearly"])]
        repeat: Option<String>,
        #[arg(long, default_value_t = 1)]
        repeat_every: u16,
        #[arg(long = "repeat-on")]
        repeat_on: Vec<String>,
        #[arg(long, default_value = "scheduled", value_parser = ["scheduled", "completion"])]
        repeat_mode: String,
        #[arg(long, conflicts_with = "repeat_count")]
        repeat_until: Option<String>,
        #[arg(long, conflicts_with = "repeat_until")]
        repeat_count: Option<u16>,
        /// Keep this many active upcoming entries (1–365).
        #[arg(long)]
        repeat_ahead: Option<u16>,
    },
    Edit {
        id: String,
        /// New title.
        #[arg(long)]
        title: Option<String>,
        /// Priority: none | low | medium | high.
        #[arg(long)]
        priority: Option<String>,
        /// Due date: YYYY-MM-DD or RFC 3339 datetime with offset.
        #[arg(long)]
        due: Option<String>,
        /// Clear the due date.
        #[arg(long)]
        clear_due: bool,
        /// Move to a different list.
        #[arg(long)]
        list: Option<String>,
        /// S6: reassign the parent (id of the new parent task).
        #[arg(long, conflicts_with = "clear_parent")]
        parent: Option<String>,
        /// S6: detach from the parent (set parent = None).
        #[arg(long)]
        clear_parent: bool,
        #[arg(long, value_parser = ["daily", "weekdays", "weekly", "monthly", "yearly"])]
        repeat: Option<String>,
        #[arg(long, default_value_t = 1)]
        repeat_every: u16,
        #[arg(long = "repeat-on")]
        repeat_on: Vec<String>,
        #[arg(long, default_value = "scheduled", value_parser = ["scheduled", "completion"])]
        repeat_mode: String,
        #[arg(long, conflicts_with = "repeat_count")]
        repeat_until: Option<String>,
        #[arg(long, conflicts_with = "repeat_until")]
        repeat_count: Option<u16>,
        /// Keep this many active upcoming entries (1–365).
        #[arg(long)]
        repeat_ahead: Option<u16>,
        #[arg(long)]
        clear_repeat: bool,
        /// Apply a rule change to this and following occurrences.
        #[arg(long, value_parser = ["this_occurrence", "this_and_following"])]
        recurrence_scope: Option<String>,
    },
    /// Materialize the bounded recurring-task planning window.
    Maintain,
    List {
        /// Filter by list name.
        #[arg(long)]
        list: Option<String>,
        /// Filter by status: todo | doing | done | cancelled.
        #[arg(long)]
        status: Option<String>,
        /// Filter by priority: none | low | medium | high.
        #[arg(long)]
        priority: Option<String>,
    },
    Show {
        id: String,
    },
    Rm {
        id: String,
    },
    /// Mark a task as done (todo|doing → done).
    Done {
        id: String,
    },
    /// Start a task (todo → doing).
    Start {
        id: String,
    },
    /// Cancel a task (todo|doing → cancelled).
    Cancel {
        id: String,
    },
    /// Reopen a task (done|cancelled → todo, clears completed_at).
    Reopen {
        id: String,
    },
}

#[derive(Subcommand)]
enum EventAction {
    Add {
        /// Title as positional shorthand: jin event add "My Event"
        #[arg(value_name = "TITLE", conflicts_with = "title")]
        title_pos: Option<String>,
        /// Title as named flag: --title "My Event"
        #[arg(long, conflicts_with = "title_pos")]
        title: Option<String>,
        /// Start: ISO 8601 datetime (2026-07-01T14:00:00) or date for --all-day (2026-07-01)
        #[arg(long)]
        start: String,
        /// End: ISO 8601 datetime or date for --all-day
        #[arg(long)]
        end: String,
        /// IANA timezone, e.g. America/New_York. Omit for floating (wall-time only).
        #[arg(long)]
        tz: Option<String>,
        /// All-day event: --start and --end expect YYYY-MM-DD dates.
        #[arg(long)]
        all_day: bool,
        /// Immutable Google account id for an explicit publication route.
        #[arg(long, requires = "calendar_id")]
        account_id: Option<String>,
        /// Immutable Google calendar id for an explicit publication route.
        #[arg(long, requires = "account_id")]
        calendar_id: Option<String>,
    },
    List,
    Show {
        id: String,
    },
    Rm {
        id: String,
    },
}

/// S6.1 auth sub-commands.
#[derive(Subcommand)]
enum AuthAction {
    /// Run the OAuth onboarding wizard and store tokens.
    Login,
    /// Show authentication status, token validity, and storage backend.
    Status,
    /// Delete stored tokens (does not revoke the token at Google).
    Logout,
}

#[derive(Subcommand)]
enum GoogleAction {
    /// List account aliases and discovered calendars.
    List,
    /// Add a pending account identity with a renameable alias.
    Add { alias: String },
    /// Authenticate or reauthenticate one immutable account id.
    Login { account_id: String },
    /// Rename an account alias without changing provider identity.
    Rename { account_id: String, alias: String },
    /// Disconnect one account and quarantine only its pending writes.
    Disconnect { account_id: String },
    /// Discover or update calendars visible to one connected account.
    Refresh { account_id: String },
    /// Enable or disable one exact calendar route.
    Calendar {
        account_id: String,
        calendar_id: String,
        #[arg(long, conflicts_with = "disable")]
        enable: bool,
        #[arg(long, conflicts_with = "enable")]
        disable: bool,
    },
}

// ──────────────────────────────────────────────────────────────
// Entry point
// ──────────────────────────────────────────────────────────────

fn main() {
    let cli = Cli::parse();
    let code = run(cli);
    process::exit(code);
}

fn run(cli: Cli) -> i32 {
    let json = cli.json;
    match dispatch(cli) {
        Ok(()) => ExitCode::Ok as i32,
        Err(err) => {
            // M2: emit versioned error envelope in --json mode; eprintln in human mode.
            let code = if let Some(jin_err) = err.downcast_ref::<JinError>() {
                ExitCode::from_jin_error(jin_err)
            } else {
                ExitCode::Other
            };
            if json {
                let env = Envelope::error(&format!("{}", code as i32), &err.to_string());
                output::print_json(&env);
            } else {
                eprintln!("error: {:#}", err);
            }
            code as i32
        }
    }
}

fn dispatch(cli: Cli) -> anyhow::Result<()> {
    let json = cli.json;
    let root_override = cli.root.clone();

    match cli.command {
        Commands::Init { root, portable } => {
            let root = root
                .or(root_override)
                .unwrap_or_else(|| std::env::current_dir().expect("cwd"));
            cmd_init(&root, portable, json)?;
        }

        Commands::Note { action } => {
            let root = resolve_root(root_override)?;
            match action {
                NoteAction::Add {
                    title_pos,
                    title,
                    body,
                } => {
                    let title = resolve_title(title, title_pos)?;
                    cmd_note_add(&root, title, body, json)?;
                }
                NoteAction::Edit {
                    id,
                    title,
                    body,
                    add_tag,
                    rm_tag,
                    properties_json,
                    expected_revision,
                } => {
                    cmd_note_edit(
                        &root,
                        NoteEditArgs {
                            id,
                            title,
                            body,
                            add_tags: add_tag,
                            rm_tags: rm_tag,
                            properties_json,
                            expected_revision,
                        },
                        json,
                    )?;
                }
                NoteAction::List { tag } => {
                    cmd_note_list(&root, tag.as_deref(), json)?;
                }
                NoteAction::Show { id } => {
                    cmd_note_show(&root, &id, json)?;
                }
                NoteAction::Rm { id } => {
                    cmd_note_rm(&root, &id, json)?;
                }
                NoteAction::Search { query } => {
                    cmd_note_search(&root, &query, json)?;
                }
                NoteAction::Restore {
                    id,
                    revision,
                    expected_revision,
                } => {
                    cmd_note_restore(&root, &id, revision, expected_revision, json)?;
                }
                NoteAction::Revisions { id } => {
                    cmd_note_revisions(&root, &id, json)?;
                }
            }
        }

        Commands::Task { action } => {
            let root = resolve_root(root_override)?;
            match action {
                TaskAction::Add {
                    title_pos,
                    title,
                    list,
                    priority,
                    due,
                    parent,
                    repeat,
                    repeat_every,
                    repeat_on,
                    repeat_mode,
                    repeat_until,
                    repeat_count,
                    repeat_ahead,
                } => {
                    let title = resolve_title(title, title_pos)?;
                    cmd_task_add(
                        &root,
                        title,
                        list,
                        priority,
                        due,
                        parent,
                        repeat,
                        repeat_every,
                        repeat_on,
                        repeat_mode,
                        repeat_until,
                        repeat_count,
                        repeat_ahead,
                        json,
                    )?;
                }
                TaskAction::Edit {
                    id,
                    title,
                    priority,
                    due,
                    clear_due,
                    list,
                    parent,
                    clear_parent,
                    repeat,
                    repeat_every,
                    repeat_on,
                    repeat_mode,
                    repeat_until,
                    repeat_count,
                    repeat_ahead,
                    clear_repeat,
                    recurrence_scope,
                } => {
                    cmd_task_edit(
                        &root,
                        &id,
                        title,
                        priority,
                        due,
                        clear_due,
                        list,
                        parent,
                        clear_parent,
                        repeat,
                        repeat_every,
                        repeat_on,
                        repeat_mode,
                        repeat_until,
                        repeat_count,
                        repeat_ahead,
                        clear_repeat,
                        recurrence_scope,
                        json,
                    )?;
                }
                TaskAction::Maintain => {
                    let changed = jin_core::ops::recurrence::maintain_task_recurrences(
                        &root,
                        chrono::Utc::now(),
                    )?;
                    if json {
                        output::print_json(&Envelope::ok(
                            "result",
                            serde_json::json!({"changed":changed}),
                        ));
                    } else {
                        println!("Recurring task planning updated: {changed}");
                    }
                }
                TaskAction::List {
                    list,
                    status,
                    priority,
                } => {
                    cmd_task_list(
                        &root,
                        list.as_deref(),
                        status.as_deref(),
                        priority.as_deref(),
                        json,
                    )?;
                }
                TaskAction::Show { id } => {
                    cmd_task_show(&root, &id, json)?;
                }
                TaskAction::Rm { id } => {
                    cmd_task_rm(&root, &id, json)?;
                }
                TaskAction::Done { id } => {
                    cmd_task_done(&root, &id, json)?;
                }
                TaskAction::Start { id } => {
                    cmd_task_transition(&root, &id, jin_core::model::TaskStatus::Doing, json)?;
                }
                TaskAction::Cancel { id } => {
                    cmd_task_transition(&root, &id, jin_core::model::TaskStatus::Cancelled, json)?;
                }
                TaskAction::Reopen { id } => {
                    cmd_task_transition(&root, &id, jin_core::model::TaskStatus::Todo, json)?;
                }
            }
        }

        Commands::Event { action } => {
            let root = resolve_root(root_override)?;
            match action {
                EventAction::Add {
                    title_pos,
                    title,
                    start,
                    end,
                    tz,
                    all_day,
                    account_id,
                    calendar_id,
                } => {
                    let title = resolve_title(title, title_pos)?;
                    cmd_event_add(
                        &root,
                        title,
                        start,
                        end,
                        tz,
                        all_day,
                        account_id,
                        calendar_id,
                        json,
                    )?;
                }
                EventAction::List => {
                    cmd_event_list(&root, json)?;
                }
                EventAction::Show { id } => {
                    cmd_event_show(&root, &id, json)?;
                }
                EventAction::Rm { id } => {
                    cmd_event_rm(&root, &id, json)?;
                }
            }
        }

        Commands::Link {
            source,
            target,
            edge_type,
        } => {
            let root = resolve_root(root_override)?;
            cmd_link(&root, &source, &target, &edge_type, json)?;
        }

        Commands::Attach { note, target, kind } => {
            let root = resolve_root(root_override)?;
            cmd_attach(&root, &note, &target, kind.as_deref(), json)?;
        }

        Commands::Promote {
            task,
            when,
            tz,
            account_id,
            calendar_id,
            jin_only,
        } => {
            let root = resolve_root(root_override)?;
            cmd_promote(
                &root,
                &task,
                &when,
                tz,
                account_id,
                calendar_id,
                jin_only,
                json,
            )?;
        }

        Commands::Today { date } => {
            let root = resolve_root(root_override)?;
            cmd_today(&root, date, json)?;
        }

        Commands::Sync => {
            let root = resolve_root(root_override)?;
            cmd_sync(&root, json)?;
        }

        Commands::Export { dest, force } => {
            let root = resolve_root(root_override)?;
            cmd_export(&root, &dest, force, json)?;
        }

        Commands::Import {
            source,
            dest,
            force,
        } => {
            cmd_import(&source, &dest, force, json)?;
        }
        Commands::Refresh => {
            let root = resolve_root(root_override)?;
            let diagnostics = api::refresh(&root)?;
            if json {
                let diagnostics = diagnostics
                    .into_iter()
                    .map(|diagnostic| diagnostic.to_string())
                    .collect::<Vec<_>>();
                output::print_json(&Envelope::ok(
                    "refresh",
                    serde_json::json!({ "diagnostics": diagnostics }),
                ));
            } else if diagnostics.is_empty() {
                println!("Workspace refreshed.");
            } else {
                println!(
                    "Workspace refreshed with {} diagnostic(s).",
                    diagnostics.len()
                );
                for diagnostic in diagnostics {
                    println!("  {diagnostic}");
                }
            }
        }
        Commands::History { kind, id } => {
            let root = resolve_root(root_override)?;
            let versions = jin_core::store::history::list(&root, &kind, &id)?;
            if json {
                output::print_json(&Envelope::ok(
                    "history",
                    serde_json::json!({ "kind": kind, "id": id, "versions": versions }),
                ));
            } else {
                for version in versions {
                    println!("{}", version.display());
                }
            }
        }

        Commands::Asset { action } => {
            let root = resolve_root(root_override)?;
            match action {
                AssetAction::Add { source } => cmd_asset_add(&root, &source, json)?,
                AssetAction::List => cmd_asset_list(&root, json)?,
                AssetAction::Repair => cmd_asset_repair(&root, json)?,
            }
        }

        Commands::Collection { action } => {
            let root = resolve_root(root_override)?;
            match action {
                CollectionAction::List => cmd_collection_list(&root, json)?,
                CollectionAction::Add { name, query_json } => {
                    cmd_collection_add(&root, name, &query_json, json)?
                }
                CollectionAction::Run { id } => cmd_collection_run(&root, &id, json)?,
            }
        }

        Commands::Capture {
            text,
            task,
            list,
            review,
            return_on,
        } => {
            let root = resolve_root(root_override)?;
            cmd_capture(&root, text, task, list, review, return_on, json)?;
        }
        Commands::Review { action } => {
            let root = resolve_root(root_override)?;
            cmd_review(&root, action, json)?;
        }

        Commands::Doctor => {
            let root = resolve_root(root_override)?;
            cmd_doctor(&root, json)?;
        }

        Commands::Auth { action } => match action {
            AuthAction::Login => {
                let root = resolve_root(root_override)?;
                cmd_auth_login(&root, json)?;
            }
            AuthAction::Status => {
                let root = resolve_root(root_override)?;
                cmd_auth_status(&root, json)?;
            }
            AuthAction::Logout => {
                let root = resolve_root(root_override)?;
                cmd_auth_logout(&root, json)?;
            }
        },
        Commands::Google { action } => {
            let root = resolve_root(root_override)?;
            cmd_google(&root, action, json)?;
        }
    }

    Ok(())
}

fn cmd_google(root: &std::path::Path, action: GoogleAction, json: bool) -> anyhow::Result<()> {
    use jin_core::google::account::GoogleAccountId;
    use jin_core::ops::google_accounts;

    match action {
        GoogleAction::Add { alias } => {
            google_accounts::add_account(root, &alias)?;
        }
        GoogleAction::Login { account_id } => {
            google_accounts::login_account(root, &GoogleAccountId::parse(account_id)?)?;
        }
        GoogleAction::Rename { account_id, alias } => {
            google_accounts::rename_account(root, &GoogleAccountId::parse(account_id)?, &alias)?;
        }
        GoogleAction::Disconnect { account_id } => {
            google_accounts::disconnect_account(root, &GoogleAccountId::parse(account_id)?)?;
        }
        GoogleAction::Refresh { account_id } => {
            let account_id = GoogleAccountId::parse(account_id)?;
            let config = Config::load(root)?;
            let tokens =
                jin_core::google::secrets::load_tokens_for_account(root, &config, &account_id)?;
            google_accounts::refresh_calendars(
                root,
                &account_id,
                &tokens.access_token,
                &jin_core::google::client::ReqwestClient,
            )?;
        }
        GoogleAction::Calendar {
            account_id,
            calendar_id,
            enable,
            disable,
        } => {
            if enable == disable {
                anyhow::bail!("choose exactly one of --enable or --disable");
            }
            google_accounts::set_calendar_enabled(
                root,
                &GoogleAccountId::parse(account_id)?,
                &calendar_id,
                enable,
            )?;
        }
        GoogleAction::List => {}
    }

    let config = Config::load(root)?;
    let accounts = jin_core::dto::GoogleAccountDto::list(&config.google_registry);
    if json {
        output::print_json(&Envelope::ok(
            "google_accounts",
            serde_json::to_value(&accounts)?,
        ));
    } else if accounts.is_empty() {
        println!("No Google accounts configured.");
    } else {
        for account in accounts {
            println!("{}  {}  {}", account.id, account.alias, account.state);
            for calendar in account.calendars {
                println!(
                    "  {}  {}  {}  {}",
                    if calendar.enabled { "on " } else { "off" },
                    calendar.access_role,
                    calendar.calendar_id,
                    calendar.name
                );
            }
        }
    }
    Ok(())
}

// ──────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────

fn resolve_root(override_root: Option<PathBuf>) -> anyhow::Result<PathBuf> {
    let root = override_root.unwrap_or_else(|| std::env::current_dir().expect("cwd"));
    // A copied portable workspace intentionally has no shared runtime config.
    // Bootstrap its local derived state before command dispatch.
    if jin_core::Config::is_portable_workspace(&root) {
        jin_core::ops::init(&root).context("initialize portable workspace")?;
    }
    Ok(root)
}

/// Index-backed CLI reads need the same relocation repair as the desktop app.
/// Keep this out of generic root resolution so export, doctor, and other
/// canonical-file commands remain usable even when a derived cache is corrupt.
fn prepare_indexed_read(root: &std::path::Path) -> anyhow::Result<()> {
    if jin_core::Config::config_path(root).exists()
        && !jin_core::Config::is_portable_workspace(root)
    {
        jin_core::ops::init(root).context("prepare legacy workspace index")?;
    }
    Ok(())
}

/// Resolve positional and named title flags into a required `String`.
/// clap handles the "both provided" case (conflicts_with). We handle "neither provided".
fn resolve_title(flag: Option<String>, pos: Option<String>) -> anyhow::Result<String> {
    flag.or(pos).ok_or_else(|| {
        anyhow::anyhow!(
            "a title is required: use positional 'jin <cmd> add \"Title\"' or '--title \"Title\"'"
        )
    })
}

// ──────────────────────────────────────────────────────────────
// Command implementations
// ──────────────────────────────────────────────────────────────

fn cmd_init(root: &std::path::Path, portable: bool, json: bool) -> anyhow::Result<()> {
    if portable {
        jin_core::ops::init_portable_workspace(root).context("init failed")?;
    } else {
        jin_core::ops::init(root).context("init failed")?;
    }
    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "message": format!("initialized jin root at {}", root.display()),
                "root": root.display().to_string()
            }),
        );
        output::print_json(&env);
    } else {
        println!("Initialized jin root at {}", root.display());
    }
    Ok(())
}

fn cmd_note_add(
    root: &std::path::Path,
    title: String,
    body: String,
    json: bool,
) -> anyhow::Result<()> {
    let cfg = Config::load(root)?;
    let note = jin_core::ops::notes::create_note(
        &cfg.notes_dir(),
        jin_core::ops::notes::CreateNoteParams {
            title,
            body,
            tags: vec![],
            folder: String::new(),
        },
    )?;
    api::refresh(root)?;
    if json {
        let dto = jin_core::dto::NoteDto::from_model(&note);
        let env = Envelope::ok("note", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Created note {} — {}", note.id(), note.title());
    }
    Ok(())
}

fn cmd_note_list(
    root: &std::path::Path,
    tag_filter: Option<&str>,
    json: bool,
) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    let dtos = api::list_notes(root, false, tag_filter, None)?;
    if json {
        let env = Envelope::ok("list", serde_json::to_value(&dtos)?);
        output::print_json(&env);
    } else {
        if dtos.is_empty() {
            println!("No notes.");
        }
        for d in &dtos {
            let tag_suffix = if d.tags.is_empty() {
                String::new()
            } else {
                format!(" [{}]", d.tags.join(", "))
            };
            println!("{} — {}{}", d.id, d.title, tag_suffix);
        }
    }
    Ok(())
}

struct NoteEditArgs {
    id: String,
    title: Option<String>,
    body: Option<String>,
    add_tags: Vec<String>,
    rm_tags: Vec<String>,
    properties_json: Option<String>,
    expected_revision: Option<u64>,
}

fn cmd_note_edit(root: &std::path::Path, args: NoteEditArgs, json: bool) -> anyhow::Result<()> {
    let properties = args
        .properties_json
        .map(|value| {
            serde_json::from_str(&value).context(
                "--properties-json must be an object containing string, number, bool, date, or string-list values",
            )
        })
        .transpose()?;
    let cfg = Config::load(root)?;
    let note = jin_core::ops::notes::edit_note(
        &cfg.notes_dir(),
        &args.id,
        jin_core::ops::notes::EditNoteParams {
            title: args.title,
            body: args.body,
            add_tags: args.add_tags,
            rm_tags: args.rm_tags,
            properties,
            expected_revision: args.expected_revision,
        },
    )?;
    api::refresh(root)?;
    if json {
        let dto = jin_core::dto::NoteDto::from_model(&note);
        let env = Envelope::ok("note", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Updated note {} — {}", note.id(), note.title());
    }
    Ok(())
}

fn cmd_note_search(root: &std::path::Path, query: &str, json: bool) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    let notes = api::search_notes(root, query)?;
    if json {
        output::print_json(&Envelope::ok("list", serde_json::to_value(notes)?));
    } else {
        for note in notes {
            println!("{} — {}", note.id, note.title);
        }
    }
    Ok(())
}

fn cmd_note_restore(
    root: &std::path::Path,
    id: &str,
    revision: u64,
    expected_revision: Option<u64>,
    json: bool,
) -> anyhow::Result<()> {
    let note =
        jin_core::ops::recovery::restore_note_revision(root, id, revision, expected_revision)?;
    api::refresh(root)?;
    if json {
        output::print_json(&Envelope::ok(
            "note",
            serde_json::to_value(jin_core::dto::NoteDto::from_model(&note))?,
        ));
    } else {
        println!(
            "Restored note {} as revision {}",
            note.id(),
            note.frontmatter.revision
        );
    }
    Ok(())
}

fn cmd_note_revisions(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    let revisions = jin_core::ops::recovery::list_revisions(root, id)?;
    if json {
        output::print_json(&Envelope::ok(
            "note_revisions",
            serde_json::json!(revisions
                .iter()
                .map(|revision| revision.revision)
                .collect::<Vec<_>>()),
        ));
    } else if revisions.is_empty() {
        println!("No recovery snapshots for note {id}.");
    } else {
        for revision in revisions {
            println!("{}", revision.revision);
        }
    }
    Ok(())
}

fn cmd_note_show(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    // Route through api::get_note so index-derived backlinks are attached.
    let dto = api::get_note(root, id)?;
    if json {
        let env = Envelope::ok("note", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("id:      {}", dto.id);
        println!("title:   {}", dto.title);
        println!("status:  {}", dto.status);
        println!("created: {}", dto.created);
        // NoteDto does not carry the markdown body; read from disk for human display.
        let cfg = Config::load(root)?;
        if let Ok(note) = jin_core::ops::notes::get_note(&cfg.notes_dir(), id) {
            if !note.body.is_empty() {
                println!("\n{}", note.body.trim());
            }
        }
    }
    Ok(())
}

fn cmd_note_rm(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    let note = jin_core::ops::notes::delete_note(&Config::load(root)?.notes_dir(), id)?;
    api::refresh(root)?;
    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true, "id": note.id(), "message": "note soft-deleted"
            }),
        );
        output::print_json(&env);
    } else {
        println!("Deleted note {} — {}", note.id(), note.title());
    }
    Ok(())
}

fn parse_recurrence(
    repeat: Option<String>,
    every: u16,
    on: Vec<String>,
    mode: String,
    until: Option<String>,
    count: Option<u16>,
    due: Option<jin_core::model::DueDate>,
) -> anyhow::Result<Option<jin_core::model::TaskRecurrence>> {
    use jin_core::model::{
        RecurrenceEnd, RecurrenceFrequency as F, RecurrenceMode as M, TaskRecurrence,
    };
    let Some(name) = repeat else { return Ok(None) };
    let anchor_due = due.ok_or_else(|| anyhow::anyhow!("--repeat requires --due"))?;
    let frequency = match name.as_str() {
        "daily" => F::Daily,
        "weekdays" | "weekly" => F::Weekly,
        "monthly" => F::Monthly,
        "yearly" => F::Yearly,
        _ => unreachable!(),
    };
    let weekdays = if name == "weekdays" {
        vec![1, 2, 3, 4, 5]
    } else {
        on.into_iter()
            .map(|x| match x.as_str() {
                "mon" => Ok(1),
                "tue" => Ok(2),
                "wed" => Ok(3),
                "thu" => Ok(4),
                "fri" => Ok(5),
                "sat" => Ok(6),
                "sun" => Ok(7),
                _ => Err(anyhow::anyhow!("invalid --repeat-on: {x}")),
            })
            .collect::<anyhow::Result<Vec<_>>>()?
    };
    let end = if let Some(value) = until {
        RecurrenceEnd::Until {
            date: chrono::NaiveDate::parse_from_str(&value, "%Y-%m-%d")?,
        }
    } else if let Some(count) = count {
        RecurrenceEnd::Count { count }
    } else {
        RecurrenceEnd::Never
    };
    let rule = TaskRecurrence {
        editor_preset: Some(name.clone()),
        series_id: String::new(),
        frequency,
        interval: every,
        weekdays,
        mode: if mode == "completion" {
            M::Completion
        } else {
            M::Scheduled
        },
        end,
        anchor_due,
        sequence: 1,
    };
    rule.validate().map_err(anyhow::Error::msg)?;
    Ok(Some(rule))
}

#[allow(clippy::too_many_arguments)]
fn cmd_task_add(
    root: &std::path::Path,
    title: String,
    list: Option<String>,
    priority: Option<String>,
    due: Option<String>,
    parent: Option<String>,
    repeat: Option<String>,
    repeat_every: u16,
    repeat_on: Vec<String>,
    repeat_mode: String,
    repeat_until: Option<String>,
    repeat_count: Option<u16>,
    repeat_ahead: Option<u16>,
    json: bool,
) -> anyhow::Result<()> {
    let before = jin_core::ops::recurrence::mutation_snapshot(root)?;
    let priority = priority.as_deref().map(parse_priority).transpose()?;
    let due = due.as_deref().map(parse_due_date).transpose()?;

    let recurrence = parse_recurrence(
        repeat,
        repeat_every,
        repeat_on,
        repeat_mode,
        repeat_until,
        repeat_count,
        due.clone(),
    )?;
    let task = jin_core::ops::workflows::create_task(
        root,
        jin_core::ops::tasks::CreateTaskParams {
            title,
            body: String::new(),
            priority,
            due,
            list,
            tags: None,
            reminders: None,
            parent,
            recurrence,
            recurrence_upcoming_count: repeat_ahead,
        },
        None,
    )?;
    api::refresh(root)?;
    if json {
        let dto = jin_core::ops::recurrence::mutation_dto(root, &task, &before)?;
        let env = Envelope::ok("task", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Created task {} — {}", task.id(), task.title());
    }
    Ok(())
}

fn cmd_task_list(
    root: &std::path::Path,
    list_filter: Option<&str>,
    status_filter: Option<&str>,
    priority_filter: Option<&str>,
    json: bool,
) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    let dtos = api::list_tasks(root, list_filter, status_filter, priority_filter, false)?;
    if json {
        let env = Envelope::ok("list", serde_json::to_value(&dtos)?);
        output::print_json(&env);
    } else {
        if dtos.is_empty() {
            println!("No tasks.");
        }
        for d in &dtos {
            let priority_tag = if d.priority != "none" {
                format!(" [{}]", d.priority)
            } else {
                String::new()
            };
            println!("[{}] {} — {}{}", d.status, d.id, d.title, priority_tag);
        }
    }
    Ok(())
}

fn cmd_task_show(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    // Route through api::get_task so index-derived backlinks are attached.
    let dto = api::get_task(root, id)?;
    if json {
        let env = Envelope::ok("task", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("id:       {}", dto.id);
        println!("title:    {}", dto.title);
        println!("status:   {}", dto.status);
        println!("priority: {}", dto.priority);
        println!("list:     {}", dto.list);
        if let Some(ref parent) = dto.parent {
            println!("parent:   {}", parent);
        }
    }
    Ok(())
}

fn cmd_task_rm(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    let task = jin_core::ops::workflows::delete_task(root, id)?;
    api::refresh(root)?;
    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true, "id": task.id(), "message": "task soft-deleted"
            }),
        );
        output::print_json(&env);
    } else {
        println!("Deleted task {} — {}", task.id(), task.title());
    }
    Ok(())
}

fn cmd_task_done(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    let before = jin_core::ops::recurrence::mutation_snapshot(root)?;
    let task =
        jin_core::ops::workflows::transition_task(root, id, jin_core::model::TaskStatus::Done)?;
    api::refresh(root)?;
    if json {
        let dto = jin_core::ops::recurrence::mutation_dto(root, &task, &before)?;
        let env = Envelope::ok("task", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Task {} marked done.", task.id());
    }
    Ok(())
}

/// Generic state-machine transition (start / cancel / reopen).
fn cmd_task_transition(
    root: &std::path::Path,
    id: &str,
    next: jin_core::model::TaskStatus,
    json: bool,
) -> anyhow::Result<()> {
    let before = jin_core::ops::recurrence::mutation_snapshot(root)?;
    let task = jin_core::ops::workflows::transition_task(root, id, next)?;
    api::refresh(root)?;
    if json {
        let dto = jin_core::ops::recurrence::mutation_dto(root, &task, &before)?;
        let env = Envelope::ok("task", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Task {} → {}", task.id(), task.frontmatter.status);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn cmd_task_edit(
    root: &std::path::Path,
    id: &str,
    title: Option<String>,
    priority: Option<String>,
    due: Option<String>,
    clear_due: bool,
    list: Option<String>,
    parent: Option<String>,
    clear_parent: bool,
    repeat: Option<String>,
    repeat_every: u16,
    repeat_on: Vec<String>,
    repeat_mode: String,
    repeat_until: Option<String>,
    repeat_count: Option<u16>,
    repeat_ahead: Option<u16>,
    clear_repeat: bool,
    recurrence_scope: Option<String>,
    json: bool,
) -> anyhow::Result<()> {
    let before = jin_core::ops::recurrence::mutation_snapshot(root)?;
    let priority = priority.as_deref().map(parse_priority).transpose()?;
    let due_param: Option<Option<jin_core::model::DueDate>> = if clear_due {
        Some(None)
    } else if let Some(ref d) = due {
        Some(Some(parse_due_date(d)?))
    } else {
        None
    };
    // S6: `clear_parent` takes priority over `parent` (mirrors clear_due).
    let parent_param: Option<Option<String>> = if clear_parent {
        Some(None)
    } else {
        parent.map(Some)
    };

    let recurrence_due = if due_param.is_some() {
        due_param.clone().flatten()
    } else if repeat.is_some() {
        let cfg = Config::load(root)?;
        jin_core::ops::tasks::get_task(&cfg.tasks_dir(), id)?
            .frontmatter
            .due
    } else {
        None
    };
    let recurrence = parse_recurrence(
        repeat,
        repeat_every,
        repeat_on,
        repeat_mode,
        repeat_until,
        repeat_count,
        recurrence_due,
    )?;
    let task = jin_core::ops::workflows::edit_task(
        root,
        id,
        jin_core::ops::tasks::EditTaskParams {
            title,
            priority,
            due: due_param,
            list,
            body: None,
            tags: None,
            section_id: None,
            clear_section: false,
            reminders: None,
            parent: parent_param,
            recurrence,
            recurrence_upcoming_count: repeat_ahead,
            clear_recurrence: clear_repeat,
            recurrence_expected: None,
            recurrence_scope: recurrence_scope.as_deref().map(|s| {
                if s == "this_and_following" {
                    jin_core::model::task::RecurrenceScope::ThisAndFollowing
                } else {
                    jin_core::model::task::RecurrenceScope::ThisOccurrence
                }
            }),
        },
    )?;
    api::refresh(root)?;
    if json {
        let dto = jin_core::ops::recurrence::mutation_dto(root, &task, &before)?;
        let env = Envelope::ok("task", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Updated task {} — {}", task.id(), task.title());
    }
    Ok(())
}

// ── Parse helpers ──────────────────────────────────────────────────────────

fn parse_priority(s: &str) -> anyhow::Result<jin_core::model::Priority> {
    match s.to_ascii_lowercase().as_str() {
        "none" => Ok(jin_core::model::Priority::None),
        "low" => Ok(jin_core::model::Priority::Low),
        "medium" => Ok(jin_core::model::Priority::Medium),
        "high" => Ok(jin_core::model::Priority::High),
        _ => Err(anyhow::anyhow!(
            "unknown priority '{}'; expected: none, low, medium, high",
            s
        )),
    }
}

fn parse_due_date(s: &str) -> anyhow::Result<jin_core::model::DueDate> {
    use chrono::{DateTime, FixedOffset, NaiveDate};
    // Try bare date first.
    if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
        return Ok(jin_core::model::DueDate::Date(d));
    }
    // Try RFC 3339 datetime with offset.
    if let Ok(dt) = DateTime::<FixedOffset>::parse_from_rfc3339(s) {
        return Ok(jin_core::model::DueDate::DateTime(dt));
    }
    Err(anyhow::anyhow!(
        "invalid due date '{}'; expected YYYY-MM-DD or RFC 3339 datetime (e.g. 2026-07-01T14:00:00-03:00)",
        s
    ))
}

#[allow(clippy::too_many_arguments)]
fn cmd_event_add(
    root: &std::path::Path,
    title: String,
    start: String,
    end: String,
    tz: Option<String>,
    all_day: bool,
    account_id: Option<String>,
    calendar_id: Option<String>,
    json: bool,
) -> anyhow::Result<()> {
    use chrono::{NaiveDate, NaiveDateTime};
    use jin_core::model::event::{TemporalValue, ValueType};

    // Validate tzid before creating anything on disk.
    if let Some(ref tzid) = tz {
        jin_core::time::validate_tzid(tzid).map_err(|reason| {
            jin_core::JinError::InvalidTimezone {
                tzid: tzid.clone(),
                reason,
            }
        })?;
    }

    let (start_tv, end_tv, start_vt, end_vt) = if all_day {
        // All-day: parse as YYYY-MM-DD dates, no time component.
        let sd = NaiveDate::parse_from_str(&start, "%Y-%m-%d").with_context(|| {
            format!("--all-day expects YYYY-MM-DD dates; got start='{}'", start)
        })?;
        let ed = NaiveDate::parse_from_str(&end, "%Y-%m-%d")
            .with_context(|| format!("--all-day expects YYYY-MM-DD dates; got end='{}'", end))?;
        (
            TemporalValue::Date(sd),
            TemporalValue::Date(ed),
            ValueType::Date,
            ValueType::Date,
        )
    } else {
        // Timed event: parse as ISO 8601 datetime.
        let parse_dt = |s: &str| -> anyhow::Result<TemporalValue> {
            NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S")
                .or_else(|_| NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M"))
                .map(TemporalValue::DateTime)
                .with_context(|| format!("invalid datetime '{}' (use YYYY-MM-DDTHH:MM:SS)", s))
        };
        (
            parse_dt(&start)?,
            parse_dt(&end)?,
            ValueType::DateTime,
            ValueType::DateTime,
        )
    };

    // Floating = timed without a timezone. All-day events never get a tzid.
    let floating = !all_day && tz.is_none();
    let start_tzid = if all_day { None } else { tz.clone() };
    let end_tzid = if all_day { None } else { tz };

    let target = match (account_id, calendar_id) {
        (Some(account_id), Some(calendar_id)) => {
            Some(jin_core::google::account::EventSyncTarget::new(
                jin_core::google::account::GoogleAccountId::parse(account_id)?,
                calendar_id,
            )?)
        }
        (None, None) => None,
        _ => unreachable!("clap requires both route arguments"),
    };
    let event = jin_core::ops::event_mutation::EventMutationService::new(root)?.create(
        jin_core::ops::events::CreateEventParams {
            title,
            body: String::new(),
            start: start_tv,
            end: end_tv,
            start_value_type: start_vt,
            end_value_type: end_vt,
            is_all_day: all_day,
            start_tzid,
            end_tzid,
            floating,
            ical_uid: None,
            description: None,
            location: None,
            attendees: None,
            conference_data: None,
            reminders: None,
        },
        target,
        &format!("cli-create-{}", jin_core::id::new_ulid()),
    )?;
    if json {
        let dto = jin_core::dto::EventDto::from_model(&event);
        let env = Envelope::ok("event", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("Created event {} — {}", event.id(), event.title());
    }
    Ok(())
}

fn cmd_event_list(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    let dtos = api::list_events(root, false)?;
    if json {
        let env = Envelope::ok("list", serde_json::to_value(&dtos)?);
        output::print_json(&env);
    } else {
        if dtos.is_empty() {
            println!("No events.");
        }
        for d in &dtos {
            println!("{} — {} [{}]", d.id, d.title, d.start);
        }
    }
    Ok(())
}

fn cmd_event_show(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    prepare_indexed_read(root)?;
    // Route through api::get_event so index-derived backlinks are attached.
    let dto = api::get_event(root, id)?;
    if json {
        let env = Envelope::ok("event", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!("id:       {}", dto.id);
        println!("title:    {}", dto.title);
        println!("status:   {}", dto.status);
        println!("start:    {}", dto.start);
        println!("end:      {}", dto.end);
        if let Some(ref tzid) = dto.start_tzid {
            println!("tzid:     {}", tzid);
        }
    }
    Ok(())
}

fn cmd_event_rm(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    let event = jin_core::ops::event_mutation::EventMutationService::new(root)?.delete_local(id)?;
    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true, "id": event.id(), "message": "event soft-deleted (cancelled)"
            }),
        );
        output::print_json(&env);
    } else {
        println!("Cancelled event {} — {}", event.id(), event.title());
    }
    Ok(())
}

fn cmd_link(
    root: &std::path::Path,
    source: &str,
    target: &str,
    edge_type_str: &str,
    json: bool,
) -> anyhow::Result<()> {
    use jin_core::model::EdgeType;

    let edge_type = EdgeType::parse(edge_type_str).ok_or_else(|| JinError::InvalidEdgeType {
        edge_type: edge_type_str.to_string(),
        reason: format!(
            "'{}' is not in the edge vocabulary. Allowed: derived-from, prep-for, references",
            edge_type_str
        ),
    })?;

    // M5: infer_kind from jin-core returns JinError::NotFound (exit 3) on miss
    let source_kind = api::infer_kind(root, source)?;
    let target_kind = api::infer_kind(root, target)?;

    jin_core::ops::link::create_link(root, source, &source_kind, target, &target_kind, edge_type)?;

    api::refresh(root)?;

    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "message": format!("created edge {} -[{}]-> {}", source, edge_type_str, target)
            }),
        );
        output::print_json(&env);
    } else {
        println!("Linked {} --[{}]--> {}", source, edge_type_str, target);
    }
    Ok(())
}

fn cmd_attach(
    root: &std::path::Path,
    note_id: &str,
    target_id: &str,
    kind: Option<&str>,
    json: bool,
) -> anyhow::Result<()> {
    use jin_core::model::EdgeType;

    let edge_type = if let Some(k) = kind {
        Some(EdgeType::parse(k).ok_or_else(|| JinError::InvalidEdgeType {
            edge_type: k.to_string(),
            reason: "not in edge vocabulary".to_string(),
        })?)
    } else {
        None
    };

    // M6: attach logic lives in jin-core
    let et = jin_core::ops::attach::attach_note(root, note_id, target_id, edge_type)?;

    api::refresh(root)?;

    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "message": format!("attached note {} to {} via {}", note_id, target_id, et)
            }),
        );
        output::print_json(&env);
    } else {
        println!("Attached note {} to {} ({})", note_id, target_id, et);
    }
    Ok(())
}

// This CLI boundary intentionally keeps each clap-derived input explicit;
// grouping them solely for lint would obscure the command contract.
#[allow(clippy::too_many_arguments)]
fn cmd_promote(
    root: &std::path::Path,
    task_id: &str,
    when: &str,
    tz: Option<String>,
    account_id: Option<String>,
    calendar_id: Option<String>,
    jin_only: bool,
    json: bool,
) -> anyhow::Result<()> {
    use chrono::NaiveDateTime;

    let start_dt = NaiveDateTime::parse_from_str(when, "%Y-%m-%dT%H:%M:%S")
        .or_else(|_| NaiveDateTime::parse_from_str(when, "%Y-%m-%dT%H:%M"))
        .with_context(|| format!("invalid --when datetime '{}'", when))?;

    // M6: promote logic lives in jin-core; it validates tzid internally.
    let target = match (account_id, calendar_id) {
        (Some(account_id), Some(calendar_id)) => {
            Some(jin_core::google::account::EventSyncTarget::new(
                jin_core::google::account::GoogleAccountId::parse(account_id)?,
                calendar_id,
            )?)
        }
        (None, None) => None,
        _ => unreachable!("clap requires both route arguments"),
    };
    let event = jin_core::ops::promote::promote_with_destination_and_operation_id(
        root,
        task_id,
        jin_core::ops::promote::PromoteParams { start_dt, tzid: tz },
        target,
        jin_only,
        &format!("promote-{}", jin_core::id::new_ulid()),
    )?;

    api::refresh(root)?;

    if json {
        let dto = jin_core::dto::EventDto::from_model(&event);
        let env = Envelope::ok("event", serde_json::to_value(&dto)?);
        output::print_json(&env);
    } else {
        println!(
            "Promoted task {} to event {} — {}",
            task_id,
            event.id(),
            event.title()
        );
    }
    Ok(())
}

fn cmd_today(root: &std::path::Path, date_str: Option<String>, json: bool) -> anyhow::Result<()> {
    use chrono::NaiveDate;

    prepare_indexed_read(root)?;

    let date = date_str
        .map(|s| {
            NaiveDate::parse_from_str(&s, "%Y-%m-%d")
                .with_context(|| format!("invalid --date '{}' (use YYYY-MM-DD)", s))
        })
        .transpose()?;

    let agenda = api::agenda_for_date(root, date)?;

    if json {
        let env = Envelope::ok("agenda", serde_json::to_value(&agenda)?);
        output::print_json(&env);
    } else {
        render_agenda_human(&agenda);
    }
    Ok(())
}

/// Human-readable renderer for the merged day agenda (S7).
fn render_agenda_human(agenda: &jin_core::dto::AgendaDto) {
    println!("Today — {} ({})", agenda.date, agenda.display_tz);

    let total = agenda.all_day_events.len() + agenda.timed_events.len();
    if total == 0 {
        println!("  nothing scheduled");
        return;
    }

    if !agenda.all_day_events.is_empty() {
        println!();
        println!("All-day:");
        for ev in &agenda.all_day_events {
            let src_tag = format!(" [{}]", ev.source);
            let recurr = if ev.recurrence_unexpanded {
                " (recurring)"
            } else {
                ""
            };
            println!("  {}{}{}", ev.title, recurr, src_tag);
            for note in &ev.prep_notes {
                println!("    prep: {} ({})", note.title, note.id);
            }
        }
    }

    if !agenda.timed_events.is_empty() {
        println!();
        println!("Schedule:");
        for ev in &agenda.timed_events {
            let src_tag = format!(" [{}]", ev.source);
            let recurr = if ev.recurrence_unexpanded {
                " (recurring)"
            } else {
                ""
            };
            println!("  {}  {}{}{}", ev.display_start, ev.title, recurr, src_tag);
            if let Some(ref task) = ev.originating_task {
                println!("    task: {} ({})", task.title, task.id);
            }
            for note in &ev.prep_notes {
                println!("    prep: {} ({})", note.title, note.id);
            }
        }
    }
}

fn cmd_export(
    root: &std::path::Path,
    dest: &std::path::Path,
    force: bool,
    json: bool,
) -> anyhow::Result<()> {
    let summary = jin_core::ops::export::export(root, dest, force)?;
    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "dest": dest.display().to_string(),
                "files_exported": summary.total_files(),
                "notes": summary.notes,
                "tasks": summary.tasks,
                "events": summary.events,
                "lists": summary.lists,
                "tags": summary.tags,
                "attachments": summary.attachments,
                "collections": summary.collections,
                "audit_included": summary.audit_included,
                "files": summary.files,
            }),
        );
        output::print_json(&env);
    } else {
        println!("Exported to {}:", dest.display());
        println!("  {} notes", summary.notes);
        println!("  {} tasks", summary.tasks);
        println!("  {} events", summary.events);
        println!("  {} lists", summary.lists);
        println!("  {} tags", summary.tags);
        println!("  {} attachments", summary.attachments);
        println!("  {} collections", summary.collections);
        if summary.audit_included {
            println!("  audit log (.jin/sync/audit.jsonl)");
        }
        println!("  {} file(s) total", summary.total_files());
    }
    Ok(())
}

fn cmd_import(
    source: &std::path::Path,
    dest: &std::path::Path,
    force: bool,
    json: bool,
) -> anyhow::Result<()> {
    let summary = jin_core::ops::export::import(source, dest, force)?;
    if json {
        output::print_json(&Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "dest": dest.display().to_string(),
                "files_imported": summary.imported_files,
                "notes": summary.notes,
                "tasks": summary.tasks,
                "events": summary.events,
                "lists": summary.lists,
                "tags": summary.tags,
                "attachments": summary.attachments,
                "collections": summary.collections,
            }),
        ));
    } else {
        println!(
            "Imported {} canonical file(s) into {}",
            summary.imported_files,
            dest.display()
        );
    }
    Ok(())
}

fn cmd_asset_add(
    root: &std::path::Path,
    source: &std::path::Path,
    json: bool,
) -> anyhow::Result<()> {
    let asset = jin_core::ops::assets::import_attachment(root, source)?;
    if json {
        output::print_json(&Envelope::ok("attachment", serde_json::to_value(asset)?));
    } else {
        println!("Imported attachment {}", asset.sha256);
    }
    Ok(())
}

fn cmd_asset_list(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let manifest = jin_core::ops::assets::load_manifest(root)?;
    let mut assets = Vec::new();
    for hash in manifest.assets.keys() {
        assets.push(jin_core::ops::assets::get_attachment(root, hash)?);
    }
    if json {
        output::print_json(&Envelope::ok("list", serde_json::to_value(assets)?));
    } else {
        for asset in assets {
            println!("{} {} {}", asset.sha256, asset.mime, asset.size);
        }
    }
    Ok(())
}

fn cmd_asset_repair(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let report = jin_core::ops::assets::repair_assets(root)?;
    if json {
        output::print_json(&Envelope::ok("result", serde_json::to_value(report)?));
    } else {
        println!(
            "Attachment repair: {} added, {} missing, {} invalid",
            report.added.len(),
            report.missing.len(),
            report.invalid.len()
        );
    }
    Ok(())
}

fn cmd_collection_list(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let collections = jin_core::ops::collections::list_collections(root)?;
    if json {
        output::print_json(&Envelope::ok("list", serde_json::to_value(collections)?));
    } else {
        for collection in collections {
            println!("{} — {}", collection.id, collection.name);
        }
    }
    Ok(())
}

fn cmd_collection_add(
    root: &std::path::Path,
    name: String,
    query_json: &str,
    json: bool,
) -> anyhow::Result<()> {
    let query = serde_json::from_str(query_json)
        .context("--query-json must be a versioned declarative Collection query")?;
    let collection = jin_core::ops::collections::create_collection(root, name, query)?;
    if json {
        output::print_json(&Envelope::ok(
            "collection",
            serde_json::to_value(collection)?,
        ));
    } else {
        println!("Created collection {} — {}", collection.id, collection.name);
    }
    Ok(())
}

fn cmd_collection_run(root: &std::path::Path, id: &str, json: bool) -> anyhow::Result<()> {
    let notes = jin_core::ops::collections::evaluate_collection(root, id)?;
    let dtos: Vec<_> = notes
        .iter()
        .map(jin_core::dto::NoteDto::from_model)
        .collect();
    if json {
        output::print_json(&Envelope::ok("list", serde_json::to_value(dtos)?));
    } else {
        for note in notes {
            println!("{} — {}", note.id(), note.title());
        }
    }
    Ok(())
}

fn cmd_capture(
    root: &std::path::Path,
    text: String,
    as_task: bool,
    list: Option<String>,
    review: bool,
    return_on: Option<String>,
    json: bool,
) -> anyhow::Result<()> {
    let cfg = Config::load(root)?;
    let return_date = return_on
        .as_deref()
        .map(|value| chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d"))
        .transpose()
        .context("--return-on must use YYYY-MM-DD")?;
    let (title, body) = jin_core::ops::capture_review::split_capture_text(&text)?;
    let capture_review = jin_core::ops::capture_review::initial_capture_review(
        review,
        return_date,
        &cfg.display_tz,
    )?;
    if as_task {
        let task = jin_core::ops::workflows::create_task_with_capture_review(
            root,
            jin_core::ops::tasks::CreateTaskParams {
                recurrence_upcoming_count: None,
                title,
                body,
                priority: None,
                due: None,
                list,
                tags: None,
                reminders: None,
                parent: None,
                recurrence: None,
            },
            None,
            capture_review,
        )?;
        api::refresh(root)?;
        if json {
            let dto = jin_core::dto::TaskDto::from_model(&task);
            let env = Envelope::ok("task", serde_json::to_value(&dto)?);
            output::print_json(&env);
        } else {
            println!("{}", task.id());
        }
    } else {
        let note = jin_core::ops::notes::create_note_with_capture_review(
            &cfg.notes_dir(),
            jin_core::ops::notes::CreateNoteParams {
                title,
                body,
                tags: vec![],
                folder: String::new(),
            },
            capture_review,
        )?;
        api::refresh(root)?;
        if json {
            let dto = jin_core::dto::NoteDto::from_model(&note);
            let env = Envelope::ok("note", serde_json::to_value(&dto)?);
            output::print_json(&env);
        } else {
            println!("{}", note.id());
        }
    }
    Ok(())
}

fn cmd_review(root: &std::path::Path, action: ReviewAction, json: bool) -> anyhow::Result<()> {
    use jin_core::model::CaptureReviewState;
    use jin_core::ops::{api, capture_review, linked_creation};
    match action {
        ReviewAction::List => {
            let items = api::list_capture_review(root)?;
            if json {
                output::print_json(&Envelope::ok("list", serde_json::to_value(items)?));
            } else {
                for item in items {
                    println!("{} {} — {}", item.kind, item.id, item.title);
                }
            }
        }
        ReviewAction::Process { kind, id } => {
            api::set_capture_review(
                root,
                capture_review::SetCaptureReviewInput {
                    kind: kind.clone(),
                    id: id.clone(),
                    state: CaptureReviewState::Processed,
                    return_on: None,
                },
            )?;
            if json {
                output::print_json(&Envelope::ok(
                    "result",
                    serde_json::json!({"ok": true, "kind": kind, "id": id, "state": "processed"}),
                ));
            } else {
                println!("Processed {kind} {id}.");
            }
        }
        ReviewAction::Defer {
            kind,
            id,
            return_on,
        } => {
            let date = chrono::NaiveDate::parse_from_str(&return_on, "%Y-%m-%d")
                .context("--return-on must use YYYY-MM-DD")?;
            api::set_capture_review(
                root,
                capture_review::SetCaptureReviewInput {
                    kind: kind.clone(),
                    id: id.clone(),
                    state: CaptureReviewState::Deferred,
                    return_on: Some(date),
                },
            )?;
            if json {
                output::print_json(&Envelope::ok(
                    "result",
                    serde_json::json!({"ok": true, "kind": kind, "id": id, "state": "deferred", "return_on": date}),
                ));
            } else {
                println!("Deferred {kind} {id} until {date}.");
            }
        }
        ReviewAction::CreateTask {
            note_id,
            expected_revision,
            title,
            excerpt,
            list,
            operation_id,
        } => {
            let (task, note) = linked_creation::review_capture_create_task(
                root,
                linked_creation::ReviewTaskFromNoteInput {
                    operation_id,
                    note_id,
                    expected_revision,
                    title,
                    excerpt,
                    list,
                },
            )?;
            api::refresh(root)?;
            if json {
                output::print_json(&Envelope::ok(
                    "result",
                    serde_json::json!({"task": task.id(), "note": note.id()}),
                ));
            }
        }
        ReviewAction::AttachEvent {
            note_id,
            expected_revision,
            event_id,
            operation_id,
        } => {
            let note = linked_creation::review_capture_attach_event(
                root,
                linked_creation::ReviewAttachNoteInput {
                    operation_id,
                    note_id,
                    expected_revision,
                    event_id,
                },
            )?;
            api::refresh(root)?;
            if json {
                output::print_json(&Envelope::ok("note", serde_json::json!({"id": note.id()})));
            }
        }
    }
    Ok(())
}

fn cmd_doctor(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let dangling = api::list_dangling(root)?;
    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": dangling.is_empty(),
                "dangling_edges": dangling,
            }),
        );
        output::print_json(&env);
    } else {
        if dangling.is_empty() {
            println!("Index healthy — no dangling edges.");
        } else {
            println!("Dangling edges ({}):", dangling.len());
            for d in &dangling {
                println!(
                    "  {} ({}) --[{}]--> {} (not found): {}",
                    d.source_id, d.source_kind, d.edge_type, d.target_id, d.reason
                );
            }
        }
    }
    Ok(())
}

// ──────────────────────────────────────────────────────────────
// Auth commands (S6.1)
// ──────────────────────────────────────────────────────────────

/// Print the Google OAuth setup wizard guidance.
/// This MUST be called before running the auth flow so the owner understands:
///   1. How to create a GCP project + enable Calendar API
///   2. How to configure the OAuth consent screen
///   3. CRITICAL: publish to "In production" (not "Testing") to avoid 7-day token expiry
///   4. How to create the Desktop OAuth client credentials
fn print_oauth_wizard_guidance() {
    println!();
    println!("Jin — Google Calendar OAuth Setup");
    println!("===================================");
    println!();
    println!("To connect Jin to Google Calendar you need a Google Cloud project and");
    println!("OAuth credentials. This is a one-time setup.");
    println!();
    println!("STEP 1 — Create a Google Cloud project");
    println!("  1. Go to https://console.cloud.google.com/");
    println!("  2. Create a new project (or select an existing one).");
    println!("  3. Enable the Google Calendar API:");
    println!("     https://console.cloud.google.com/apis/library/calendar-json.googleapis.com");
    println!();
    println!("STEP 2 — Configure the OAuth consent screen");
    println!("  1. Go to https://console.cloud.google.com/apis/credentials/consent");
    println!(
        "  2. Choose \"External\" user type (or \"Internal\" if this is a Workspace account)."
    );
    println!("  3. Fill in the App name and your email address.");
    println!();
    println!("  *** IMPORTANT — Publish to \"In production\" ***");
    println!("  Under \"Publishing status\", publish the app to \"In production\"");
    println!("  A personal/few-known-users app may qualify for a verification exception,");
    println!("  but can still show an unverified warning and user cap.");
    println!();
    println!("  If you leave the app in \"Testing\" status, refresh tokens for sensitive");
    println!("  OAuth scopes (including Calendar) expire after ~7 days, forcing you to");
    println!("  re-authenticate every week.");
    println!();
    println!("  A public app requesting sensitive Calendar scopes requires Google");
    println!("  verification. Publishing to production is not the same as verification.");
    println!();
    println!("STEP 3 — Create OAuth credentials");
    println!("  1. Go to https://console.cloud.google.com/apis/credentials");
    println!("  2. Click \"Create Credentials\" → \"OAuth client ID\".");
    println!("  3. Choose \"Desktop app\" as the application type.");
    println!("  4. Note the Client ID and Client Secret.");
    println!();
    println!("STEP 4 — Configure Jin");
    println!("  Add to your .jin/config.toml:");
    println!();
    println!("    [google]");
    println!("    client_id = \"YOUR_CLIENT_ID.apps.googleusercontent.com\"");
    println!("    client_secret = \"YOUR_CLIENT_SECRET\"");
    println!();
    println!("  Or set environment variables:");
    println!("    export JIN_GOOGLE_CLIENT_ID=\"YOUR_CLIENT_ID.apps.googleusercontent.com\"");
    println!("    export JIN_GOOGLE_CLIENT_SECRET=\"YOUR_CLIENT_SECRET\"");
    println!();
}

fn cmd_auth_login(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    use std::io::BufRead;

    print_oauth_wizard_guidance();

    println!("Press Enter once you have set your credentials, or Ctrl-C to abort.");
    let stdin = std::io::stdin();
    let _ = stdin.lock().lines().next();

    // Load credentials (fails with Auth error / exit 5 if not configured)
    let cfg = Config::load(root)?;
    let creds = jin_core::google::config::GoogleCredentials::load(&cfg)?;

    // Run the PKCE + loopback flow
    let tokens = jin_core::google::auth::run_auth_flow(&creds)?;

    // Persist tokens
    jin_core::google::secrets::save_tokens(root, &cfg, &tokens)?;

    let backend = jin_core::google::secrets::detect_backend(root, &cfg);

    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "message": "Authentication successful",
                "backend": backend.name(),
            }),
        );
        output::print_json(&env);
    } else {
        println!("Authentication successful!");
        println!("Tokens stored via: {}", backend.name());
        println!("Run 'jin auth status' to verify.");
    }
    Ok(())
}

fn cmd_auth_status(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let cfg = Config::load(root)?;
    let backend = jin_core::google::secrets::detect_backend(root, &cfg);

    match jin_core::google::secrets::load_tokens(root, &cfg) {
        Ok(tokens) => {
            let expired = tokens.is_expired();
            if json {
                let env = Envelope::ok(
                    "result",
                    serde_json::json!({
                        "authenticated": true,
                        "expired": expired,
                        "expires_at": tokens.expires_at,
                        "scope": tokens.scope,
                        "client_id": tokens.client_id,
                        "account": tokens.account,
                        "backend": backend.name(),
                    }),
                );
                output::print_json(&env);
            } else {
                println!(
                    "Status:  {}",
                    if expired {
                        "Authenticated (access token expired — will refresh on next sync)"
                    } else {
                        "Authenticated"
                    }
                );
                println!("Backend: {}", backend.name());
                println!("Scope:   {}", tokens.scope);
                if let Some(account) = &tokens.account {
                    println!("Account: {account}");
                }
            }
        }
        Err(_) => {
            // No tokens stored or cannot be loaded — not authenticated.
            if json {
                let env = Envelope::ok(
                    "result",
                    serde_json::json!({
                        "authenticated": false,
                        "backend": backend.name(),
                        "message": "Not authenticated. Run 'jin auth login' to connect to Google Calendar.",
                    }),
                );
                output::print_json(&env);
            } else {
                println!("Not authenticated.");
                println!("Run 'jin auth login' to connect to Google Calendar.");
            }
        }
    }
    Ok(())
}

fn cmd_sync(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    // Propagate JinError via `?` so `run`'s error handler can map it to the
    // correct exit code (5 for auth, 6 for offline) and print the message.
    let summary = jin_core::ops::sync::sync(root)?;

    if json {
        let env = Envelope::ok("result", serde_json::to_value(&summary)?);
        output::print_json(&env);
    } else {
        println!(
            "Sync complete — pulled: {}, pushed: {}, resolved: {}, conflicts: {}, status: {}",
            summary.pulled, summary.pushed, summary.resolved, summary.conflicts, summary.status
        );
        if summary.resolved > 0 {
            println!(
                "  {} conflict(s) auto-resolved (audit log: {})",
                summary.resolved,
                summary
                    .audit_log_path
                    .as_deref()
                    .unwrap_or(".jin/sync/audit.jsonl")
            );
        }
        for e in &summary.errors {
            eprintln!("  warning: {e}");
        }
        if summary.conflicts > 0 {
            // Genuinely unresolvable — none expected in MVP.
            println!(
                "  {} conflict(s) require manual resolution.",
                summary.conflicts
            );
        }
    }

    // S6.3: auto-resolved conflicts are NOT errors → exit 0.
    // Only genuinely unresolvable conflicts (none in MVP) cause exit 4.
    if summary.conflicts > 0 {
        return Err(JinError::SyncConflict(format!(
            "{} conflict(s) could not be auto-resolved",
            summary.conflicts
        ))
        .into());
    }

    Ok(())
}

fn cmd_auth_logout(root: &std::path::Path, json: bool) -> anyhow::Result<()> {
    let cfg = Config::load(root)?;
    let deleted = jin_core::google::secrets::delete_tokens(root, &cfg)?;

    let message = if deleted {
        "Logged out. Tokens have been deleted."
    } else {
        "Logged out (no stored credentials to remove)."
    };

    if json {
        let env = Envelope::ok(
            "result",
            serde_json::json!({
                "ok": true,
                "deleted": deleted,
                "message": message,
            }),
        );
        output::print_json(&env);
    } else {
        println!("{message}");
        if deleted {
            println!("Note: this does not revoke the token at Google.");
            println!("Run 'jin auth login' to re-authenticate.");
        }
    }
    Ok(())
}
