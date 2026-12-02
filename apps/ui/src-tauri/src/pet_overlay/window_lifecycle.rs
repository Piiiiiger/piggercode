use super::{PET_OVERLAY_WINDOW_LABEL, PET_OVERLAY_WINDOW_ROUTE};
use crate::pet_overlay::placement::{
    resolve_pet_overlay_parking_position, DesktopPetOverlayMonitorRect, DesktopPetOverlayPosition,
    Rect,
};
use tauri::utils::config::Color;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DesktopPetOverlayMacMouseSettings {
    pub(crate) accept_first_mouse: bool,
    pub(crate) accepts_mouse_moved_events: bool,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_CAN_JOIN_ALL_SPACES: usize = 1 << 0;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE: usize = 1 << 1;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_MANAGED: usize = 1 << 2;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_TRANSIENT: usize = 1 << 3;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_STATIONARY: usize = 1 << 4;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_PARTICIPATES_IN_CYCLE: usize = 1 << 5;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_IGNORES_CYCLE: usize = 1 << 6;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_PRIMARY: usize = 1 << 7;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_AUXILIARY: usize = 1 << 8;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_NONE: usize = 1 << 9;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_ALLOWS_TILING: usize = 1 << 11;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_DISALLOWS_TILING: usize = 1 << 12;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_STYLE_MASK_CLOSABLE: usize = 1 << 1;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_STYLE_MASK_MINIATURIZABLE: usize = 1 << 2;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) const MACOS_STYLE_MASK_RESIZABLE: usize = 1 << 3;

#[cfg(target_os = "macos")]
const _: () = {
    use objc2_app_kit::{NSWindowCollectionBehavior, NSWindowStyleMask};
    assert!(NSWindowStyleMask::Closable.0 == MACOS_STYLE_MASK_CLOSABLE);
    assert!(NSWindowStyleMask::Miniaturizable.0 == MACOS_STYLE_MASK_MINIATURIZABLE);
    assert!(NSWindowStyleMask::Resizable.0 == MACOS_STYLE_MASK_RESIZABLE);
    assert!(NSWindowCollectionBehavior::CanJoinAllSpaces.0 == MACOS_COLLECTION_BEHAVIOR_CAN_JOIN_ALL_SPACES);
    assert!(NSWindowCollectionBehavior::MoveToActiveSpace.0 == MACOS_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE);
    assert!(NSWindowCollectionBehavior::Managed.0 == MACOS_COLLECTION_BEHAVIOR_MANAGED);
    assert!(NSWindowCollectionBehavior::Transient.0 == MACOS_COLLECTION_BEHAVIOR_TRANSIENT);
    assert!(NSWindowCollectionBehavior::Stationary.0 == MACOS_COLLECTION_BEHAVIOR_STATIONARY);
    assert!(NSWindowCollectionBehavior::ParticipatesInCycle.0 == MACOS_COLLECTION_BEHAVIOR_PARTICIPATES_IN_CYCLE);
    assert!(NSWindowCollectionBehavior::IgnoresCycle.0 == MACOS_COLLECTION_BEHAVIOR_IGNORES_CYCLE);
    assert!(NSWindowCollectionBehavior::FullScreenPrimary.0 == MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_PRIMARY);
    assert!(NSWindowCollectionBehavior::FullScreenAuxiliary.0 == MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_AUXILIARY);
    assert!(NSWindowCollectionBehavior::FullScreenNone.0 == MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_NONE);
    assert!(NSWindowCollectionBehavior::FullScreenAllowsTiling.0 == MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_ALLOWS_TILING);
    assert!(NSWindowCollectionBehavior::FullScreenDisallowsTiling.0 == MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_DISALLOWS_TILING);
};

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn resolve_pet_overlay_macos_style_mask_bits(existing_bits: usize) -> usize {
    existing_bits
        & !(MACOS_STYLE_MASK_CLOSABLE
            | MACOS_STYLE_MASK_MINIATURIZABLE
            | MACOS_STYLE_MASK_RESIZABLE)
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn resolve_pet_overlay_macos_collection_behavior_bits(existing_bits: usize) -> usize {
    let cleared_conflicts = existing_bits
        & !(MACOS_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE
            | MACOS_COLLECTION_BEHAVIOR_MANAGED
            | MACOS_COLLECTION_BEHAVIOR_TRANSIENT
            | MACOS_COLLECTION_BEHAVIOR_PARTICIPATES_IN_CYCLE
            | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_PRIMARY
            | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_NONE
            | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_ALLOWS_TILING);
    cleared_conflicts
        | MACOS_COLLECTION_BEHAVIOR_CAN_JOIN_ALL_SPACES
        | MACOS_COLLECTION_BEHAVIOR_STATIONARY
        | MACOS_COLLECTION_BEHAVIOR_IGNORES_CYCLE
        | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_AUXILIARY
        | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_DISALLOWS_TILING
}

pub(crate) fn resolve_pet_overlay_macos_mouse_settings(
    is_macos: bool,
) -> Option<DesktopPetOverlayMacMouseSettings> {
    if !is_macos {
        return None;
    }

    Some(DesktopPetOverlayMacMouseSettings {
        accept_first_mouse: true,
        accepts_mouse_moved_events: true,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayWindowSpec {
    pub label: &'static str,
    pub route: &'static str,
    pub title: &'static str,
    pub transparent: bool,
    pub visible: bool,
    pub focused: bool,
    pub decorations: bool,
    pub resizable: bool,
    pub minimizable: bool,
    pub maximizable: bool,
    pub closable: bool,
    pub skip_taskbar: bool,
    pub always_on_top: bool,
    pub background_color: Option<Color>,
}

pub(crate) fn build_pet_overlay_window_spec(always_on_top: bool) -> DesktopPetOverlayWindowSpec {
    DesktopPetOverlayWindowSpec {
        label: PET_OVERLAY_WINDOW_LABEL,
        route: PET_OVERLAY_WINDOW_ROUTE,
        title: "PiggerCode Pet Overlay",
        transparent: true,
        visible: false,
        focused: false,
        decorations: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        closable: false,
        skip_taskbar: true,
        always_on_top,
        background_color: Some(Color(0, 0, 0, 0)),
    }
}

pub(crate) fn build_pet_overlay_window_navigation_url(
    current_url: &tauri::Url,
) -> Result<tauri::Url, String> {
    let preserved_query_pairs: Vec<(String, String)> = current_url
        .query_pairs()
        .filter(|(key, _)| key != "desktopPetOverlayWindow")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    let mut next = current_url.clone();
    next.set_path("/desktop/pet-overlay");
    next.set_query(None);
    {
        let mut query = next.query_pairs_mut();
        query.append_pair("desktopPetOverlayWindow", "1");
        for (key, value) in preserved_query_pairs {
            query.append_pair(&key, &value);
        }
    }
    Ok(next)
}

pub(crate) fn resolve_pet_overlay_ignore_cursor_events(input_locked: bool) -> bool {
    input_locked
}

pub(crate) fn monitor_to_logical_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> Rect {
    let scale_factor = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.000_1 {
        monitor.scale_factor()
    } else {
        fallback_scale_factor.max(0.000_1)
    };
    Rect {
        x: monitor.position().x as f64 / scale_factor,
        y: monitor.position().y as f64 / scale_factor,
        width: monitor.size().width as f64 / scale_factor,
        height: monitor.size().height as f64 / scale_factor,
    }
}

fn resolve_pet_overlay_monitor_id(monitor: &tauri::Monitor) -> String {
    let name = monitor
        .name()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("display");
    format!(
        "{}@{},{}:{}x{}:{:.4}",
        name,
        monitor.position().x,
        monitor.position().y,
        monitor.size().width,
        monitor.size().height,
        monitor.scale_factor(),
    )
}

fn monitor_to_overlay_monitor_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> DesktopPetOverlayMonitorRect {
    DesktopPetOverlayMonitorRect {
        id: resolve_pet_overlay_monitor_id(monitor),
        rect: monitor_to_logical_rect(monitor, fallback_scale_factor),
    }
}

pub(crate) fn resolve_pet_overlay_available_monitor_rects<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Vec<DesktopPetOverlayMonitorRect> {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let monitors = overlay_window
        .available_monitors()
        .or_else(|_| app.available_monitors())
        .unwrap_or_default();

    monitors
        .into_iter()
        .map(|monitor| monitor_to_overlay_monitor_rect(&monitor, overlay_scale_factor))
        .collect()
}

pub(crate) fn resolve_pet_overlay_monitor_rect_with_id<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
    preferred_monitor_id: Option<&str>,
) -> DesktopPetOverlayMonitorRect {
    let available = resolve_pet_overlay_available_monitor_rects(app, overlay_window);
    if let Some(preferred_monitor_id) = preferred_monitor_id {
        if let Some(monitor) = available
            .iter()
            .find(|monitor| monitor.id == preferred_monitor_id)
        {
            return monitor.clone();
        }
    }

    DesktopPetOverlayMonitorRect {
        id: "current".to_string(),
        rect: resolve_pet_overlay_monitor_rect(app, overlay_window),
    }
}

pub(crate) fn resolve_pet_overlay_monitor_rect<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Rect {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let from_overlay_current = overlay_window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor, overlay_scale_factor));
    let from_overlay_primary = overlay_window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor, overlay_scale_factor));

    let from_main = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.current_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_to_logical_rect(&monitor, main_scale_factor))
    });
    let from_main_primary = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_to_logical_rect(&monitor, main_scale_factor))
    });

    from_overlay_current
        .or(from_main)
        .or(from_overlay_primary)
        .or(from_main_primary)
        .unwrap_or(Rect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        })
}

pub(crate) fn ensure_pet_overlay_window<R: Runtime>(
    app: &AppHandle<R>,
    always_on_top: bool,
) -> Result<WebviewWindow<R>, String> {
    if let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) {
        let _ = window.set_minimizable(false);
        let _ = window.set_maximizable(false);
        let _ = window.set_closable(false);
        let _ = window.set_always_on_top(always_on_top);
        let _ = window.set_visible_on_all_workspaces(true);
        apply_pet_overlay_macos_window_settings(&window)?;
        navigate_pet_overlay_window_to_route(&window)?;
        return Ok(window);
    }

    let spec = build_pet_overlay_window_spec(always_on_top);
    let builder = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.route.into()))
        .title(spec.title)
        .decorations(spec.decorations)
        .resizable(spec.resizable)
        .minimizable(spec.minimizable)
        .maximizable(spec.maximizable)
        .closable(spec.closable)
        .focused(spec.focused)
        .always_on_top(spec.always_on_top)
        .visible_on_all_workspaces(true)
        .transparent(spec.transparent)
        .visible(spec.visible)
        .skip_taskbar(spec.skip_taskbar);

    #[cfg(target_os = "macos")]
    let builder = if let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) {
        builder.accept_first_mouse(settings.accept_first_mouse)
    } else {
        builder
    };

    let window = builder.build().map_err(|error| error.to_string())?;

    // Start click-through until the cursor hit-test or input region evaluates interactive bounds.
    // On Linux, tao's CursorIgnoreEvents unwraps the realized gdk::Window, so input_shape_combine_region
    // is applied once the window is shown rather than while hidden at build time.
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window.set_ignore_cursor_events(true);
    }
    window
        .set_background_color(spec.background_color)
        .map_err(|error| error.to_string())?;
    apply_pet_overlay_macos_window_settings(&window)?;
    navigate_pet_overlay_window_to_route(&window)?;
    Ok(window)
}

#[cfg(target_os = "macos")]
pub(crate) fn apply_pet_overlay_macos_window_settings<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    use objc2_app_kit::{
        NSAccessibility, NSAccessibilitySystemFloatingWindowSubrole, NSWindowCollectionBehavior,
        NSWindowStyleMask,
    };

    let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) else {
        return Ok(());
    };
    let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
    let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
    if ns_window.isMiniaturized() {
        ns_window.deminiaturize(None);
    }
    let sanitized_style_mask = NSWindowStyleMask(resolve_pet_overlay_macos_style_mask_bits(
        ns_window.styleMask().0,
    ));
    if ns_window.styleMask() != sanitized_style_mask {
        ns_window.setStyleMask(sanitized_style_mask);
    }
    ns_window.setAcceptsMouseMovedEvents(settings.accepts_mouse_moved_events);
    ns_window.setHidesOnDeactivate(false);
    ns_window.setCanHide(false);
    ns_window.setExcludedFromWindowsMenu(true);
    ns_window.setAccessibilitySubrole(Some(unsafe { NSAccessibilitySystemFloatingWindowSubrole }));
    let next_behavior = NSWindowCollectionBehavior(
        resolve_pet_overlay_macos_collection_behavior_bits(ns_window.collectionBehavior().0),
    );
    ns_window.setCollectionBehavior(next_behavior);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn apply_pet_overlay_macos_window_settings<R: Runtime>(
    _window: &WebviewWindow<R>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "linux")]
pub(crate) fn apply_pet_overlay_linux_input_shape<R: Runtime>(
    window: &WebviewWindow<R>,
    rects: Option<&[crate::pet_overlay::hit_test::InteractiveIntRect]>,
) {
    use gtk::cairo::{RectangleInt, Region};
    use gtk::prelude::WidgetExt;

    let Ok(gtk_window) = window.gtk_window() else {
        return;
    };
    match rects {
        None => {
            gtk_window.input_shape_combine_region(None);
        }
        Some(slice) => {
            let cairo_rects: Vec<RectangleInt> = slice
                .iter()
                .filter(|r| r.width > 0 && r.height > 0)
                .map(|r| RectangleInt::new(r.x, r.y, r.width, r.height))
                .collect();
            let region = if cairo_rects.is_empty() {
                Region::create()
            } else {
                Region::create_rectangles(&cairo_rects)
            };
            gtk_window.input_shape_combine_region(Some(&region));
            if let Some(gdk_window) = gtk_window.window() {
                gdk_window.input_shape_combine_region(&region, 0, 0);
            }
        }
    }
}

pub(crate) fn park_pet_overlay_window_offscreen<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let parking =
        resolve_pet_overlay_parking_position(resolve_pet_overlay_monitor_rect(app, window));
    set_pet_overlay_window_frame(
        window,
        DesktopPetOverlayPosition {
            x: parking.x,
            y: parking.y,
        },
        1.0,
        1.0,
    )?;
    show_pet_overlay_window_if_hidden(window)
}

pub(crate) fn show_pet_overlay_window_if_hidden<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let is_visible = window.is_visible().map_err(|error| error.to_string())?;
    if should_show_pet_overlay_window(is_visible) {
        #[cfg(target_os = "macos")]
        {
            if let Ok(ns_window_ptr) = window.ns_window() {
                let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
                ns_window.orderFrontRegardless();
                return Ok(());
            }
        }
        window.show().map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn should_show_pet_overlay_window(is_visible: bool) -> bool {
    !is_visible
}

pub(crate) fn set_pet_overlay_window_frame<R: Runtime>(
    window: &WebviewWindow<R>,
    position: DesktopPetOverlayPosition,
    width: f64,
    height: f64,
) -> Result<(), String> {
    window
        .set_size(LogicalSize::new(width.max(1.0), height.max(1.0)))
        .map_err(|error| error.to_string())?;
    window
        .set_position(LogicalPosition::new(position.x, position.y))
        .map_err(|error| error.to_string())
}

pub(crate) fn navigate_pet_overlay_window_to_route<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let current_url = window.url().map_err(|error| error.to_string())?;
    let target_url = build_pet_overlay_window_navigation_url(&current_url)?;
    if current_url.as_str() == target_url.as_str() {
        return Ok(());
    }

    window
        .navigate(target_url)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    #[test]
    fn pet_overlay_window_spec_is_hidden_transparent_and_taskbarless() {
        let spec = build_pet_overlay_window_spec(true);

        assert_eq!(spec.label, "pet_overlay");
        assert_eq!(spec.route, "/desktop/pet-overlay?desktopPetOverlayWindow=1",);
        assert!(spec.transparent);
        assert!(!spec.visible);
        assert!(!spec.focused);
        assert!(!spec.decorations);
        assert!(!spec.resizable);
        assert!(!spec.minimizable);
        assert!(!spec.maximizable);
        assert!(!spec.closable);
        assert!(spec.skip_taskbar);
        assert!(spec.always_on_top);
        assert_eq!(spec.background_color, Some(Color(0, 0, 0, 0)));
    }

    #[test]
    fn pet_overlay_window_joins_all_macos_spaces_when_visible() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("source should contain production code before tests");

        assert!(
            production_source.contains(".visible_on_all_workspaces(true)"),
            "new pet overlay windows should join all macOS Spaces",
        );
        assert!(
            production_source.contains("set_visible_on_all_workspaces(true)"),
            "reused pet overlay windows should re-assert all-Spaces visibility",
        );
        assert!(
            production_source.contains("setCanHide(false)"),
            "macOS pet overlay should resist NSApplication hide (Cmd+H)",
        );
        assert!(
            production_source.contains("setExcludedFromWindowsMenu(true)"),
            "macOS pet overlay should stay excluded from the Windows/Dock menu",
        );
        assert!(
            production_source.contains("NSAccessibilitySystemFloatingWindowSubrole"),
            "macOS pet overlay should report a floating accessibility subrole rather than AXStandardWindow",
        );
        assert!(
            production_source.contains("orderFrontRegardless()"),
            "macOS pet overlay should order front without stealing key/main window focus",
        );
        assert!(
            production_source.contains("setCollectionBehavior("),
            "macOS pet overlay should apply stationary collection behavior",
        );
    }

    #[test]
    fn macos_style_mask_strips_miniaturizable_closable_and_resizable_bits() {
        let borderless_fullsize = 1 << 15;
        let initial = borderless_fullsize
            | MACOS_STYLE_MASK_CLOSABLE
            | MACOS_STYLE_MASK_MINIATURIZABLE
            | MACOS_STYLE_MASK_RESIZABLE;

        let resolved = resolve_pet_overlay_macos_style_mask_bits(initial);

        assert_eq!(resolved, borderless_fullsize);
    }

    #[test]
    fn macos_collection_behavior_keeps_overlay_stationary_across_spaces_and_clears_conflicting_bits() {
        let preserved_extra_bit = 1 << 17;
        let conflicting_initial = MACOS_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE
            | MACOS_COLLECTION_BEHAVIOR_MANAGED
            | MACOS_COLLECTION_BEHAVIOR_TRANSIENT
            | MACOS_COLLECTION_BEHAVIOR_PARTICIPATES_IN_CYCLE
            | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_PRIMARY
            | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_NONE
            | MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_ALLOWS_TILING
            | preserved_extra_bit;

        let resolved = resolve_pet_overlay_macos_collection_behavior_bits(conflicting_initial);

        assert_ne!(resolved & MACOS_COLLECTION_BEHAVIOR_CAN_JOIN_ALL_SPACES, 0);
        assert_ne!(resolved & MACOS_COLLECTION_BEHAVIOR_STATIONARY, 0);
        assert_ne!(resolved & MACOS_COLLECTION_BEHAVIOR_IGNORES_CYCLE, 0);
        assert_ne!(resolved & MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_AUXILIARY, 0);
        assert_ne!(resolved & MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_DISALLOWS_TILING, 0);
        assert_ne!(resolved & preserved_extra_bit, 0);

        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_MOVE_TO_ACTIVE_SPACE, 0);
        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_MANAGED, 0);
        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_TRANSIENT, 0);
        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_PARTICIPATES_IN_CYCLE, 0);
        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_PRIMARY, 0);
        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_NONE, 0);
        assert_eq!(resolved & MACOS_COLLECTION_BEHAVIOR_FULL_SCREEN_ALLOWS_TILING, 0);
    }

    #[test]
    fn pet_overlay_navigation_url_preserves_existing_query_and_targets_overlay_route() {
        let current_url =
            tauri::Url::parse("http://localhost:8081/sessions?serverId=srv-1").expect("valid URL");

        let target_url = build_pet_overlay_window_navigation_url(&current_url)
            .expect("navigation URL should build");

        assert_eq!(target_url.path(), "/desktop/pet-overlay");
        assert_eq!(
            target_url.query(),
            Some("desktopPetOverlayWindow=1&serverId=srv-1"),
        );
    }

    #[test]
    fn input_locked_overlay_ignores_cursor_events_for_click_through() {
        assert!(resolve_pet_overlay_ignore_cursor_events(true));
        assert!(!resolve_pet_overlay_ignore_cursor_events(false));
    }

    #[test]
    fn visible_pet_overlay_does_not_need_a_second_show_call() {
        assert!(should_show_pet_overlay_window(false));
        assert!(!should_show_pet_overlay_window(true));
    }

    #[test]
    fn macos_pet_overlay_accepts_first_mouse_and_mouse_moved_events() {
        assert_eq!(
            resolve_pet_overlay_macos_mouse_settings(true),
            Some(DesktopPetOverlayMacMouseSettings {
                accept_first_mouse: true,
                accepts_mouse_moved_events: true,
            }),
        );
        assert_eq!(resolve_pet_overlay_macos_mouse_settings(false), None);
    }

    #[test]
    fn monitor_resolution_prefers_current_monitor_before_primary_monitor_fallback() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let overlay_current = source
            .find("overlay_window\n        .current_monitor()")
            .expect("overlay current monitor lookup should exist");
        let main_current = source
            .find("main.current_monitor()")
            .expect("main current monitor lookup should exist");
        let overlay_primary = source
            .find("overlay_window.primary_monitor()")
            .expect("overlay primary monitor fallback should exist");
        let main_primary = source
            .find("main.primary_monitor()")
            .expect("main primary monitor fallback should exist");

        assert!(
            overlay_current < overlay_primary,
            "overlay current monitor should be consulted before overlay primary monitor fallback",
        );
        assert!(
            main_current < main_primary,
            "main current monitor should be consulted before main primary monitor fallback",
        );
        assert!(
            overlay_current < main_primary,
            "overlay current monitor should be part of the first resolution tier before primary fallback",
        );
    }
}
