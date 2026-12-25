//! Desktop menus and the single router for every menu command.
//!
//! Two menus can issue the same app commands — the tray menu on every desktop platform, and the
//! macOS app menu — so the id → action decision lives here once rather than in each menu's own
//! handler. muda delivers every `MenuEvent` to one global channel, so this is registered once at
//! the app level ([`tauri::Builder::on_menu_event`]) and never per menu: registering it twice would
//! call `app.exit(0)` twice for one Quit, and the second exit finds the shutdown handoff already
//! used and quits without waiting for it.
//!
//! macOS needs its own app menu because tauri's default one ends in muda's *predefined* Quit, whose
//! native action is `terminate:`. That bypasses `RunEvent::ExitRequested` entirely — it emits no
//! menu event and offers no `prevent_exit` — so the quit handoff in [`crate::shutdown`] could never
//! run. Everything below mirrors `tauri::menu::Menu::default` item for item, except that Quit is our
//! own item routed through [`handle_menu_event`] to `app.exit(0)`.
//!
//! Dock → Quit, OS logout, OS shutdown and force quit still terminate the app without reaching
//! `ExitRequested`; `crate::shutdown` documents that as leaving the daemon exactly where it was.

#[cfg(desktop)]
use tauri::{menu::MenuEvent, AppHandle};

#[cfg(target_os = "macos")]
use tauri::menu::{
    AboutMetadata, Menu, MenuItemBuilder, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
    WINDOW_SUBMENU_ID,
};

#[cfg(desktop)]
pub mod ids;

#[cfg(target_os = "macos")]
use ids::QUIT_APP_MENU_ID;
#[cfg(desktop)]
use ids::{resolve_desktop_menu_action, DesktopMenuAction};

#[cfg(target_os = "macos")]
use crate::tray::model::TrayLabels;

/// Tells the main webview to navigate to Settings › Updates; the webview owns routing.
#[cfg(desktop)]
pub const OPEN_UPDATES_REQUESTED_EVENT: &str = "desktop_open_updates_requested";
/// Tells the main webview to navigate to Settings.
#[cfg(desktop)]
pub const OPEN_SETTINGS_REQUESTED_EVENT: &str = "desktop_open_settings_requested";

#[cfg(desktop)]
pub fn handle_menu_event(app: &AppHandle, event: MenuEvent) {
    let Some(action) = resolve_desktop_menu_action(event.id().0.as_str()) else {
        return;
    };
    match action {
        DesktopMenuAction::ShowMainWindow => {
            crate::window_chrome::request_show_main_window(app);
        }
        DesktopMenuAction::OpenUpdates => crate::menu_bar::open_main_window_at(
            app,
            crate::menu_bar::MainWindowDestination::Updates,
        ),
        DesktopMenuAction::OpenSettings => crate::menu_bar::open_main_window_at(
            app,
            crate::menu_bar::MainWindowDestination::Settings,
        ),
        // Held once by `crate::shutdown` so the webview can honour the background-service
        // preference before the app goes.
        DesktopMenuAction::QuitApp => crate::menu_bar::quit(app),
        DesktopMenuAction::StopServicesAndQuit => crate::menu_bar::stop_services_and_quit(app),
        DesktopMenuAction::ToggleStartAtLogin => crate::menu_bar::toggle_start_at_login(app),
        DesktopMenuAction::ClosePetOverlay => {
            crate::pet_overlay::request_close_from_context_menu(app)
        }
        DesktopMenuAction::Service { action, relay_url } => {
            crate::menu_bar::run_service_action(app, action, relay_url)
        }
    }
}

/// tauri's default menu, with its predefined Quit replaced by one that reaches the handoff, in the
/// words the web UI last sent: macOS translates none of it.
///
/// The Window and Help submenus keep tauri's own ids because tauri registers those two with NSApp
/// by id (`setWindowsMenu` / `setHelpMenu`); a different id silently loses the macOS window list
/// and the Help search field.
#[cfg(target_os = "macos")]
pub fn build_app_menu(app: &AppHandle, labels: &TrayLabels) -> tauri::Result<Menu<tauri::Wry>> {
    let words = &labels.app_menu;
    let package_info = app.package_info();
    let config = app.config();
    let about_metadata = AboutMetadata {
        name: Some(package_info.name.clone()),
        version: Some(package_info.version.to_string()),
        copyright: config.bundle.copyright.clone(),
        authors: config
            .bundle
            .publisher
            .clone()
            .map(|publisher| vec![publisher]),
        ..Default::default()
    };

    let quit_item = MenuItemBuilder::with_id(QUIT_APP_MENU_ID, &labels.quit)
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let app_menu = Submenu::with_items(
        app,
        package_info.name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, Some(&words.about), Some(about_metadata))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some(&words.services))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some(&words.hide))?,
            &PredefinedMenuItem::hide_others(app, Some(&words.hide_others))?,
            &PredefinedMenuItem::show_all(app, Some(&words.show_all))?,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        &words.file,
        true,
        &[&PredefinedMenuItem::close_window(
            app,
            Some(&words.close_window),
        )?],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        &words.edit,
        true,
        &[
            &PredefinedMenuItem::undo(app, Some(&words.undo))?,
            &PredefinedMenuItem::redo(app, Some(&words.redo))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(&words.cut))?,
            &PredefinedMenuItem::copy(app, Some(&words.copy))?,
            &PredefinedMenuItem::paste(app, Some(&words.paste))?,
            &PredefinedMenuItem::select_all(app, Some(&words.select_all))?,
        ],
    )?;

    let view_menu = Submenu::with_items(
        app,
        &words.view,
        true,
        &[&PredefinedMenuItem::fullscreen(
            app,
            Some(&words.full_screen),
        )?],
    )?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        &words.window,
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(&words.minimize))?,
            &PredefinedMenuItem::maximize(app, Some(&words.zoom))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, Some(&words.close_window))?,
        ],
    )?;

    let help_menu = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, &words.help, true, &[])?;

    Menu::with_items(
        app,
        &[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ],
    )
}

/// Puts the app menu into the words of `labels` when the web UI's language changed. tauri tells
/// macOS again which of its submenus are Window and Help.
#[cfg(target_os = "macos")]
pub fn replace_app_menu(app: &AppHandle, labels: &TrayLabels) {
    let replaced = build_app_menu(app, labels).and_then(|menu| app.set_menu(menu));
    if let Err(error) = replaced {
        log::warn!("failed to rebuild the app menu: {error}");
    }
}
