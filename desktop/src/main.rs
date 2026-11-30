#![cfg_attr(
    all(feature = "bundled-backend", not(debug_assertions)),
    windows_subsystem = "windows"
)]

mod backend_launch;
mod backend_process;
mod connection;
mod host_diagnostics;
mod lifecycle;
mod report_download;
mod scope_menu;
mod single_instance;
#[cfg(feature = "webview-smoke")]
mod smoke;
#[cfg(windows)]
mod titlebar;

use connection::{allowed_navigation, user_root, Connection};
use serde::Deserialize;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    webview::NewWindowResponse,
    Manager, WebviewUrl, WebviewWindowBuilder,
};

const MENU_SHORTCUT_BRIDGE: &str = r#"window.addEventListener('keydown', event => {
  if (event.key.toLowerCase() !== 'p' || !event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.isComposing) window.dispatchEvent(new Event('genzoroom:open-settings'));
}, true);"#;

fn open_diagnostics(app: &tauri::AppHandle, port: u16) {
    if let Some(window) = app.get_webview_window("diagnostics") {
        let _ = window.set_focus();
        return;
    }
    // WebView2 window creation in a synchronous event callback can deadlock.
    let app = app.clone();
    std::thread::spawn(move || {
        let Ok(root) = user_root() else { return };
        let url = format!("http://127.0.0.1:{port}/developer")
            .parse()
            .unwrap();
        let downloads = report_download::Downloads::default();
        let result = WebviewWindowBuilder::new(&app, "diagnostics", WebviewUrl::External(url))
            .title("GenzoRoom Developer Diagnostics")
            .inner_size(1280.0, 850.0)
            .data_directory(root.join("webview2"))
            .disable_drag_drop_handler()
            .devtools(true)
            .initialization_script(report_download::bridge())
            .on_download(move |webview, event| downloads.handle(webview, event, port))
            .on_permission_request(move |webview, kind| {
                report_download::permission(webview, kind, port)
            })
            .on_navigation(move |url| allowed_navigation(url, port))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_page_load(observe_page)
            .on_document_title_changed(observe_title)
            .build();
        match result {
            Ok(window) => {
                #[cfg(windows)]
                titlebar::apply_dark_theme(&window);
            }
            Err(_) => eprintln!("GenzoRoom desktop: diagnostics_window_failed"),
        }
    });
}

fn run() -> Result<(), &'static str> {
    if !cfg!(windows) {
        return Err("windows_required");
    }
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let check_backend = arguments == ["--check-backend"];
    let smoke = cfg!(feature = "webview-smoke") && arguments == ["--webview-smoke"];
    let auto_smoke = cfg!(feature = "webview-smoke") && arguments == ["--auto-smoke"];
    let unready_smoke =
        cfg!(feature = "webview-smoke") && arguments == ["--frontend-unready-smoke"];
    let bootstrap_failure_smoke =
        cfg!(feature = "webview-smoke") && arguments == ["--bootstrap-failure-smoke"];
    let process_smoke = cfg!(feature = "webview-smoke") && arguments == ["--process-smoke"];
    let crash_smoke = cfg!(feature = "webview-smoke")
        && matches!(arguments.as_slice(), [mode] if mode == "--backend-crash-smoke" || mode == "--backend-crash-hold-smoke");
    let recovery_smoke =
        cfg!(feature = "webview-smoke") && arguments == ["--startup-recovery-smoke"];
    #[cfg(feature = "webview-smoke")]
    if arguments == ["--startup-timeout-smoke"] {
        backend_process::BackendProcess::startup_timeout_smoke()?;
        return Err("smoke_timeout_missing");
    }
    let restart_smoke = cfg!(feature = "webview-smoke")
        && (arguments == ["--restart-smoke"] || arguments == ["--restart-failure-smoke"]);
    let environment = arguments == ["--environment-backend"];
    let manual = arguments == ["--manual-backend"] || check_backend || smoke;
    if !arguments.is_empty()
        && !manual
        && !auto_smoke
        && !unready_smoke
        && !bootstrap_failure_smoke
        && !process_smoke
        && !environment
        && !restart_smoke
        && !crash_smoke
        && !recovery_smoke
    {
        return Err("unsupported_arguments");
    }
    let _instance_lock = if check_backend || process_smoke {
        None
    } else {
        Some(single_instance::acquire()?)
    };
    let (owner, connection) = if manual {
        let connection = Connection::load()?;
        if connection.launch_id.is_some() {
            return Err("backend_is_managed_by_another_host");
        }
        connection.verify_backend()?;
        (None, connection)
    } else {
        let (owner, connection) = if environment || auto_smoke {
            backend_process::BackendProcess::start_mode(true, false)?
        } else {
            backend_process::BackendProcess::start().or_else(|code| {
                // The selected profile may be inaccessible; recover without opening or replacing it.
                // Conflict and timeout retain their explicit startup errors, never adopting a listener.
                if code == "backend_startup_failed" {
                    backend_process::BackendProcess::start_mode(false, true)
                } else {
                    Err(code)
                }
            })?
        };
        (Some(owner), connection)
    };
    if check_backend {
        println!("GenzoRoom desktop: backend_verified");
        return Ok(());
    }
    #[cfg(feature = "webview-smoke")]
    if process_smoke {
        return owner.unwrap().process_smoke();
    }
    let port = connection.port;
    let mut bootstrap = connection.bootstrap_url();
    if bootstrap_failure_smoke {
        bootstrap.set_fragment(Some("invalid-isolated-smoke-token"));
    }
    let state = lifecycle::Lifecycle::new(owner);
    let exit_state = state.clone();
    let application = tauri::Builder::default()
        .manage(state.clone())
        .manage(scope_menu::Presentation::default())
        .invoke_handler(tauri::generate_handler![
            lifecycle::desktop_lifecycle,
            set_native_menu_language,
            set_native_edit_menu_state,
            scope_menu::set_native_scope_menu_state
        ])
        .menu(|app| {
            let preferences =
                MenuItem::with_id(app, "preferences", "Preferences", true, Some("Ctrl+P"))?;
            let lens_database = MenuItem::with_id(
                app,
                "lens-database",
                "Manage Lens Database…",
                true,
                None::<&str>,
            )?;
            let file_separator = PredefinedMenuItem::separator(app)?;
            let exit = MenuItem::with_id(app, "exit", "Exit", true, Some("Ctrl+Q"))?;
            let file = Submenu::with_id_and_items(
                app,
                "file",
                "File",
                true,
                &[&preferences, &lens_database, &file_separator, &exit],
            )?;
            let fullscreen =
                MenuItem::with_id(app, "fullscreen", "Full screen", true, None::<&str>)?;
            let diagnostics = MenuItem::with_id(
                app,
                "diagnostics",
                "Developer Diagnostics",
                true,
                None::<&str>,
            )?;
            let scope = scope_menu::build(app)?;
            let view =
                Submenu::with_id_and_items(app, "view", "View", true, &[&fullscreen, &scope])?;
            let help_separator = PredefinedMenuItem::separator(app)?;
            let about = MenuItem::with_id(app, "about", "About GenzoRoom", true, None::<&str>)?;
            let help = Submenu::with_id_and_items(
                app,
                "help",
                "Help",
                true,
                &[&diagnostics, &help_separator, &about],
            )?;
            let copy_all = MenuItem::with_id(
                app,
                "edit-copy-all",
                "Copy all settings",
                false,
                None::<&str>,
            )?;
            let copy_selected = MenuItem::with_id(
                app,
                "edit-copy-selected",
                "Copy selected settings…",
                false,
                None::<&str>,
            )?;
            let edit_separator = PredefinedMenuItem::separator(app)?;
            let paste = MenuItem::with_id(
                app,
                "edit-paste",
                "Paste copied settings",
                false,
                None::<&str>,
            )?;
            let paste_selected = MenuItem::with_id(
                app,
                "edit-paste-selected",
                "Paste selected settings…",
                false,
                None::<&str>,
            )?;
            let edit = Submenu::with_id_and_items(
                app,
                "edit",
                "Edit",
                true,
                &[
                    &copy_all,
                    &copy_selected,
                    &edit_separator,
                    &paste,
                    &paste_selected,
                ],
            )?;
            Menu::with_items(app, &[&file, &edit, &view, &help])
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "diagnostics" => open_diagnostics(app, port),
            "preferences" => dispatch_main_event(app, "genzoroom:open-settings"),
            "lens-database" => dispatch_main_event(app, "genzoroom:open-lens-database"),
            "about" => dispatch_main_event(app, "genzoroom:show-about"),
            "edit-copy-all" => dispatch_main_event(app, "genzoroom:edit-copy-all"),
            "edit-copy-selected" => dispatch_main_event(app, "genzoroom:edit-copy-selected"),
            "edit-paste" => dispatch_main_event(app, "genzoroom:edit-paste"),
            "edit-paste-selected" => dispatch_main_event(app, "genzoroom:edit-paste-selected"),
            "exit" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
            "fullscreen" => {
                if let Some(window) = app
                    .webview_windows()
                    .values()
                    .find(|window| window.is_focused().unwrap_or(false))
                {
                    let _ = window.set_fullscreen(!window.is_fullscreen().unwrap_or(false));
                }
            }
            id => scope_menu::dispatch(app, id),
        })
        .setup(move |app| {
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("desktop-lifecycle")
                    .local(false)
                    .window("main")
                    .remote(format!("http://127.0.0.1:{port}/*"))
                    .permission("allow-desktop-lifecycle"),
            )?;
            #[cfg(feature = "webview-smoke")]
            smoke::start_timeout(app.handle());
            let mut config = app.config().app.windows[0].clone();
            if cfg!(feature = "bundled-backend") {
                config.title = "GenzoRoom".into();
            }
            config.url = WebviewUrl::External(bootstrap.clone());
            let handle = app.handle().clone();
            let downloads = report_download::Downloads::default();
            let main_window = WebviewWindowBuilder::from_config(app, &config)?
                .initialization_script(lifecycle::bridge(unready_smoke))
                .initialization_script(MENU_SHORTCUT_BRIDGE)
                .initialization_script(report_download::bridge())
                .on_download(move |webview, event| downloads.handle(webview, event, port))
                .on_permission_request(move |webview, kind| {
                    report_download::permission(webview, kind, port)
                })
                .data_directory(user_root().map_err(std::io::Error::other)?.join("webview2"))
                .on_navigation(move |url| allowed_navigation(url, port))
                .on_new_window(move |url, _| {
                    if allowed_navigation(&url, port)
                        && url.path() == "/developer"
                        && url.query().is_none()
                        && url.fragment().is_none()
                    {
                        open_diagnostics(&handle, port);
                    }
                    NewWindowResponse::Deny
                })
                .on_page_load(observe_page)
                .on_document_title_changed(observe_title)
                .build()?;
            #[cfg(windows)]
            titlebar::apply_dark_theme(&main_window);
            state.monitor(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    let state = window.state::<std::sync::Arc<lifecycle::Lifecycle>>();
                    if !state.approved.load(std::sync::atomic::Ordering::SeqCst) {
                        api.prevent_close();
                        state.request_close(window.app_handle());
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .map_err(|_| "window_runtime_failed")?;
    application.run(move |app, event| {
        if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
            if !exit_state
                .approved
                .load(std::sync::atomic::Ordering::SeqCst)
            {
                api.prevent_exit();
                if let Some(code) = code {
                    exit_state
                        .exit_code
                        .store(code, std::sync::atomic::Ordering::SeqCst);
                }
                exit_state.request_exit(app);
            }
        }
    });
    Ok(())
}

fn dispatch_main_event(app: &tauri::AppHandle, event_name: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let script = format!("window.dispatchEvent(new Event('{event_name}'))");
        let _ = window.eval(&script);
    }
}

#[tauri::command]
fn set_native_edit_menu_state(
    app: tauri::AppHandle,
    copy_all: bool,
    copy_selected: bool,
    paste: bool,
    paste_selected: bool,
) -> Result<(), String> {
    let menu = app
        .menu()
        .ok_or_else(|| "native_menu_unavailable".to_owned())?;
    let edit = menu
        .get("edit")
        .and_then(|kind| kind.as_submenu().cloned())
        .ok_or_else(|| "native_menu_submenu_missing".to_owned())?;
    for (id, enabled) in [
        ("edit-copy-all", copy_all),
        ("edit-copy-selected", copy_selected),
        ("edit-paste", paste),
        ("edit-paste-selected", paste_selected),
    ] {
        let item = edit
            .get(id)
            .and_then(|kind| kind.as_menuitem().cloned())
            .ok_or_else(|| "native_menu_item_missing".to_owned())?;
        item.set_enabled(enabled)
            .map_err(|_| "native_menu_update_failed".to_owned())?;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct NativeMenuLabels {
    file: &'static str,
    edit: &'static str,
    copy_all: &'static str,
    copy_selected: &'static str,
    paste: &'static str,
    paste_selected: &'static str,
    preferences: &'static str,
    lens_database: &'static str,
    exit: &'static str,
    view: &'static str,
    fullscreen: &'static str,
    help: &'static str,
    diagnostics: &'static str,
    about: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeEditMenuShortcuts {
    copy_all: String,
    copy_selected: String,
    paste: String,
    paste_selected: String,
}

fn native_menu_item_text(label: &str, shortcut: &str) -> String {
    format!("{label}\t{shortcut}")
}

fn native_menu_labels(language: &str) -> Result<NativeMenuLabels, &'static str> {
    match language {
        "ja" => Ok(NativeMenuLabels {
            file: "ファイル",
            edit: "編集",
            copy_all: "全設定をコピー",
            copy_selected: "項目を選んでコピー…",
            paste: "コピー済み設定をペースト",
            paste_selected: "項目を選んでペースト…",
            preferences: "環境設定",
            lens_database: "レンズデータベースを管理…",
            exit: "終了",
            view: "表示",
            fullscreen: "全画面表示",
            help: "ヘルプ",
            diagnostics: "開発者ページ",
            about: "GenzoRoomについて",
        }),
        "en" => Ok(NativeMenuLabels {
            file: "File",
            edit: "Edit",
            copy_all: "Copy all settings",
            copy_selected: "Copy selected settings…",
            paste: "Paste copied settings",
            paste_selected: "Paste selected settings…",
            preferences: "Preferences",
            lens_database: "Manage Lens Database…",
            exit: "Exit",
            view: "View",
            fullscreen: "Full Screen",
            help: "Help",
            diagnostics: "Developer Diagnostics",
            about: "About GenzoRoom",
        }),
        _ => Err("unsupported_language"),
    }
}

fn set_menu_item_text(
    submenu: &Submenu<tauri::Wry>,
    item_id: &str,
    text: &str,
) -> Result<(), &'static str> {
    let item = submenu
        .get(item_id)
        .and_then(|kind| kind.as_menuitem().cloned())
        .ok_or("native_menu_item_missing")?;
    item.set_text(text).map_err(|_| "native_menu_update_failed")
}

#[tauri::command]
fn set_native_menu_language(
    app: tauri::AppHandle,
    language: String,
    shortcuts: NativeEditMenuShortcuts,
    scope_shortcuts: scope_menu::Shortcuts,
) -> Result<(), String> {
    let labels = native_menu_labels(&language).map_err(str::to_owned)?;
    let menu = app
        .menu()
        .ok_or_else(|| "native_menu_unavailable".to_owned())?;
    for (submenu_id, title) in [
        ("file", labels.file),
        ("edit", labels.edit),
        ("view", labels.view),
        ("help", labels.help),
    ] {
        let submenu = menu
            .get(submenu_id)
            .and_then(|kind| kind.as_submenu().cloned())
            .ok_or_else(|| "native_menu_submenu_missing".to_owned())?;
        submenu
            .set_text(title)
            .map_err(|_| "native_menu_update_failed".to_owned())?;
        let item_labels: &[(&str, &str)] = match submenu_id {
            "file" => &[
                ("preferences", labels.preferences),
                ("lens-database", labels.lens_database),
                ("exit", labels.exit),
            ],
            "edit" => &[
                ("edit-copy-all", labels.copy_all),
                ("edit-copy-selected", labels.copy_selected),
                ("edit-paste", labels.paste),
                ("edit-paste-selected", labels.paste_selected),
            ],
            "view" => &[("fullscreen", labels.fullscreen)],
            _ => &[("diagnostics", labels.diagnostics), ("about", labels.about)],
        };
        for (item_id, item_text) in item_labels {
            let text = match *item_id {
                "edit-copy-all" => native_menu_item_text(item_text, &shortcuts.copy_all),
                "edit-copy-selected" => native_menu_item_text(item_text, &shortcuts.copy_selected),
                "edit-paste" => native_menu_item_text(item_text, &shortcuts.paste),
                "edit-paste-selected" => {
                    native_menu_item_text(item_text, &shortcuts.paste_selected)
                }
                _ => item_text.to_string(),
            };
            set_menu_item_text(&submenu, item_id, &text).map_err(str::to_owned)?;
        }
    }
    scope_menu::set_language(&app, language == "ja", &scope_shortcuts)
}

fn observe_page(window: tauri::WebviewWindow, payload: tauri::webview::PageLoadPayload<'_>) {
    if window.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
        let _ = set_native_edit_menu_state(window.app_handle().clone(), false, false, false, false);
        let _ = scope_menu::set_native_scope_menu_state(window.app_handle().clone(), None);
        // A reloaded document must register its own save guard before accepting Close.
        window
            .state::<std::sync::Arc<lifecycle::Lifecycle>>()
            .page_started(window.app_handle());
    }
    #[cfg(feature = "webview-smoke")]
    smoke::page_loaded(window, payload);
    #[cfg(not(feature = "webview-smoke"))]
    let _ = (window, payload);
}

fn observe_title(window: tauri::WebviewWindow, title: String) {
    #[cfg(feature = "webview-smoke")]
    smoke::title_changed(window, title);
    #[cfg(not(feature = "webview-smoke"))]
    let _ = (window, title);
}

fn main() {
    if let Err(code) = run() {
        // Tauri/HTTP errors may include a bootstrap URL; expose only fixed error codes.
        eprintln!("GenzoRoom desktop failed: {code}");
        host_diagnostics::startup_failed(code);
        std::process::exit(1);
    }
}

#[cfg(test)]
mod native_menu_tests {
    use super::{native_menu_item_text, native_menu_labels, NativeMenuLabels};

    #[test]
    fn native_edit_menu_state_is_in_the_limited_main_webview_permission() {
        let scoped_permission = include_str!("../permissions/lifecycle.toml");
        let generated_permission =
            include_str!("../permissions/autogenerated/set_native_edit_menu_state.toml");
        let scope_permission =
            include_str!("../permissions/autogenerated/set_native_scope_menu_state.toml");
        assert!(scope_permission.contains("commands.allow = [\"set_native_scope_menu_state\"]"));
        let compiled_acl = include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json"));
        assert!(scoped_permission.contains(
            "commands.allow = [\"desktop_lifecycle\", \"set_native_menu_language\", \"set_native_edit_menu_state\", \"set_native_scope_menu_state\"]"
        ));
        assert!(generated_permission.contains("commands.allow = [\"set_native_edit_menu_state\"]"));
        assert!(compiled_acl
            .contains("\"allow-desktop-lifecycle\":{\"identifier\":\"allow-desktop-lifecycle\""));
        assert!(compiled_acl.contains(
            "\"commands\":{\"allow\":[\"desktop_lifecycle\",\"set_native_menu_language\",\"set_native_edit_menu_state\",\"set_native_scope_menu_state\"]"
        ));
        assert!(!scoped_permission.contains("commands.allow = [\"*\"]"));
    }

    #[test]
    fn native_menu_labels_follow_supported_app_languages() {
        assert_eq!(
            native_menu_labels("ja"),
            Ok(NativeMenuLabels {
                file: "ファイル",
                edit: "編集",
                copy_all: "全設定をコピー",
                copy_selected: "項目を選んでコピー…",
                paste: "コピー済み設定をペースト",
                paste_selected: "項目を選んでペースト…",
                preferences: "環境設定",
                lens_database: "レンズデータベースを管理…",
                exit: "終了",
                view: "表示",
                fullscreen: "全画面表示",
                help: "ヘルプ",
                diagnostics: "開発者ページ",
                about: "GenzoRoomについて",
            })
        );
        assert_eq!(
            native_menu_labels("en"),
            Ok(NativeMenuLabels {
                file: "File",
                edit: "Edit",
                copy_all: "Copy all settings",
                copy_selected: "Copy selected settings…",
                paste: "Paste copied settings",
                paste_selected: "Paste selected settings…",
                preferences: "Preferences",
                lens_database: "Manage Lens Database…",
                exit: "Exit",
                view: "View",
                fullscreen: "Full Screen",
                help: "Help",
                diagnostics: "Developer Diagnostics",
                about: "About GenzoRoom",
            })
        );
        assert_eq!(native_menu_labels("fr"), Err("unsupported_language"));
    }

    #[test]
    fn native_edit_menu_appends_the_shortcut_strings_supplied_by_frontend() {
        assert_eq!(
            native_menu_item_text("Copy all settings", "⌘+C"),
            "Copy all settings\t⌘+C"
        );
        assert_eq!(
            native_menu_item_text("項目を選んでペースト…", "Ctrl+Alt+V"),
            "項目を選んでペースト…\tCtrl+Alt+V"
        );
    }

    #[test]
    fn native_menu_language_ipc_accepts_frontend_camel_case_shortcut_fields() {
        let shortcuts: super::NativeEditMenuShortcuts = serde_json::from_str(
            r#"{"copyAll":"⌘+C","copySelected":"⌘+⌥+C","paste":"⌘+V","pasteSelected":"⌘+⌥+V"}"#,
        )
        .unwrap();
        assert_eq!(
            native_menu_item_text("Copy all settings", &shortcuts.copy_all),
            "Copy all settings\t⌘+C"
        );
        assert_eq!(
            native_menu_item_text("Copy selected settings…", &shortcuts.copy_selected),
            "Copy selected settings…\t⌘+⌥+C"
        );
        assert_eq!(
            native_menu_item_text("Paste copied settings", &shortcuts.paste),
            "Paste copied settings\t⌘+V"
        );
        assert_eq!(
            native_menu_item_text("Paste selected settings…", &shortcuts.paste_selected),
            "Paste selected settings…\t⌘+⌥+V"
        );
    }
}
