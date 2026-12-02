use super::measured_layout::{
    DesktopPetOverlayMeasuredLayoutPayload, DesktopPetOverlayRelativeRectPayload,
};

pub(crate) const MASCOT_HIT_MASK_GRID_SIZE: usize = 32;
pub(crate) const CONTROLS_HIT_SLOP_PX: f64 = 6.0;
const COMPACT_PRE_MEASURE_TOTAL_PADDING_PX: f64 = 24.0;
const EXPANDED_FALLBACK_RIGHT_INSET_PX: f64 = 36.0;
const EXPANDED_FALLBACK_BOTTOM_INSET_PX: f64 = 18.0;
const EXPANDED_FALLBACK_TRAY_WIDTH_PX: f64 = 276.0;
const EXPANDED_FALLBACK_TRAY_GAP_PX: f64 = 8.0;
const EXPANDED_FALLBACK_SPRITE_WIDTH_PX: f64 = 92.0;
const EXPANDED_FALLBACK_SPRITE_HEIGHT_PX: f64 = 100.0;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct InteractiveIntRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct DesktopPetOverlayHitTestInput<'a> {
    pub visible: bool,
    pub enabled: bool,
    pub input_locked: bool,
    pub expanded: bool,
    pub is_dragging: bool,
    pub window_width: f64,
    pub window_height: f64,
    pub layout: Option<&'a DesktopPetOverlayMeasuredLayoutPayload>,
    pub mascot_hit_mask: Option<&'a [u32; MASCOT_HIT_MASK_GRID_SIZE]>,
}

#[derive(Clone, Copy, Debug)]
struct EffectiveInteractiveRegions {
    mascot: DesktopPetOverlayRelativeRectPayload,
    tray: Option<DesktopPetOverlayRelativeRectPayload>,
    controls: Option<DesktopPetOverlayRelativeRectPayload>,
}

pub(crate) fn sanitize_mascot_hit_mask(
    raw: Option<&[u32]>,
) -> Option<[u32; MASCOT_HIT_MASK_GRID_SIZE]> {
    let slice = raw?;
    if slice.len() != MASCOT_HIT_MASK_GRID_SIZE {
        return None;
    }
    let mut out = [0u32; MASCOT_HIT_MASK_GRID_SIZE];
    let mut any_non_zero = false;
    for (idx, &row) in slice.iter().enumerate() {
        out[idx] = row;
        if row != 0 {
            any_non_zero = true;
        }
    }
    if any_non_zero {
        Some(out)
    } else {
        None
    }
}

fn inflate_rect_clamped(
    rect: DesktopPetOverlayRelativeRectPayload,
    slop: f64,
    window_width: f64,
    window_height: f64,
) -> DesktopPetOverlayRelativeRectPayload {
    let min_x = (rect.x - slop).max(0.0);
    let min_y = (rect.y - slop).max(0.0);
    let max_x = (rect.x + rect.width + slop).min(window_width.max(1.0));
    let max_y = (rect.y + rect.height + slop).min(window_height.max(1.0));
    DesktopPetOverlayRelativeRectPayload {
        x: min_x,
        y: min_y,
        width: (max_x - min_x).max(0.0),
        height: (max_y - min_y).max(0.0),
    }
}

fn resolve_effective_regions(
    input: DesktopPetOverlayHitTestInput<'_>,
) -> EffectiveInteractiveRegions {
    let win_w = input.window_width.max(1.0);
    let win_h = input.window_height.max(1.0);

    if let Some(layout) = input.layout {
        return EffectiveInteractiveRegions {
            mascot: layout.mascot,
            tray: if input.expanded { layout.tray } else { None },
            controls: if input.expanded {
                layout
                    .controls
                    .map(|rect| inflate_rect_clamped(rect, CONTROLS_HIT_SLOP_PX, win_w, win_h))
            } else {
                None
            },
        };
    }

    if !input.expanded {
        let mascot_w = if win_w > COMPACT_PRE_MEASURE_TOTAL_PADDING_PX + 16.0 {
            win_w - COMPACT_PRE_MEASURE_TOTAL_PADDING_PX
        } else {
            win_w
        };
        let mascot_h = if win_h > COMPACT_PRE_MEASURE_TOTAL_PADDING_PX + 16.0 {
            win_h - COMPACT_PRE_MEASURE_TOTAL_PADDING_PX
        } else {
            win_h
        };
        return EffectiveInteractiveRegions {
            mascot: DesktopPetOverlayRelativeRectPayload {
                x: 0.0,
                y: 0.0,
                width: mascot_w.max(1.0),
                height: mascot_h.max(1.0),
            },
            tray: None,
            controls: None,
        };
    }

    let mascot_w = EXPANDED_FALLBACK_SPRITE_WIDTH_PX.min(win_w).max(1.0);
    let mascot_h = EXPANDED_FALLBACK_SPRITE_HEIGHT_PX.min(win_h).max(1.0);
    let mascot_x = (win_w - mascot_w - EXPANDED_FALLBACK_RIGHT_INSET_PX).max(0.0);
    let mascot_y = (win_h - mascot_h - EXPANDED_FALLBACK_BOTTOM_INSET_PX).max(0.0);
    let tray_w = EXPANDED_FALLBACK_TRAY_WIDTH_PX.min(win_w).max(1.0);
    let tray_x = (win_w - tray_w - EXPANDED_FALLBACK_RIGHT_INSET_PX).max(0.0);
    let tray_h = (mascot_y - EXPANDED_FALLBACK_TRAY_GAP_PX).max(0.0);

    EffectiveInteractiveRegions {
        mascot: DesktopPetOverlayRelativeRectPayload {
            x: mascot_x,
            y: mascot_y,
            width: mascot_w,
            height: mascot_h,
        },
        tray: if tray_h > 1.0 {
            Some(DesktopPetOverlayRelativeRectPayload {
                x: tray_x,
                y: 0.0,
                width: tray_w,
                height: tray_h,
            })
        } else {
            None
        },
        controls: None,
    }
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn point_in_rect(x: f64, y: f64, rect: DesktopPetOverlayRelativeRectPayload) -> bool {
    rect.width > 0.0
        && rect.height > 0.0
        && x >= rect.x
        && x <= rect.x + rect.width
        && y >= rect.y
        && y <= rect.y + rect.height
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
fn point_in_mascot(
    x: f64,
    y: f64,
    mascot: DesktopPetOverlayRelativeRectPayload,
    mask: Option<&[u32; MASCOT_HIT_MASK_GRID_SIZE]>,
) -> bool {
    if !point_in_rect(x, y, mascot) {
        return false;
    }
    let Some(mask) = mask else {
        return true;
    };
    let nx = ((x - mascot.x) / mascot.width.max(1.0)).clamp(0.0, 0.999_999);
    let ny = ((y - mascot.y) / mascot.height.max(1.0)).clamp(0.0, 0.999_999);
    let gx = (nx * (MASCOT_HIT_MASK_GRID_SIZE as f64)) as usize;
    let gy = (ny * (MASCOT_HIT_MASK_GRID_SIZE as f64)) as usize;
    ((mask[gy] >> gx) & 1) == 1
}

#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
pub(crate) fn should_ignore_cursor_at_window_point(
    input: DesktopPetOverlayHitTestInput<'_>,
    point: Option<(f64, f64)>,
) -> bool {
    if !input.visible || !input.enabled || input.input_locked {
        return true;
    }
    if input.is_dragging {
        return false;
    }
    let Some((x, y)) = point else {
        return true;
    };
    let win_w = input.window_width.max(1.0);
    let win_h = input.window_height.max(1.0);
    if !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 || x > win_w || y > win_h {
        return true;
    }

    let regions = resolve_effective_regions(input);
    if regions.tray.is_some_and(|tray| point_in_rect(x, y, tray)) {
        return false;
    }
    if regions
        .controls
        .is_some_and(|controls| point_in_rect(x, y, controls))
    {
        return false;
    }
    if point_in_mascot(x, y, regions.mascot, input.mascot_hit_mask) {
        return false;
    }

    true
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn rect_to_int_rect(rect: DesktopPetOverlayRelativeRectPayload) -> Option<InteractiveIntRect> {
    if !rect.x.is_finite()
        || !rect.y.is_finite()
        || !rect.width.is_finite()
        || !rect.height.is_finite()
        || rect.width <= 0.0
        || rect.height <= 0.0
    {
        return None;
    }
    let x0 = rect.x.floor() as i32;
    let y0 = rect.y.floor() as i32;
    let x1 = (rect.x + rect.width).ceil() as i32;
    let y1 = (rect.y + rect.height).ceil() as i32;
    let width = (x1 - x0).max(0);
    let height = (y1 - y0).max(0);
    if width == 0 || height == 0 {
        None
    } else {
        Some(InteractiveIntRect {
            x: x0,
            y: y0,
            width,
            height,
        })
    }
}

/// Returns `None` when the full window should accept input (during an active drag), `Some(vec![])`
/// when the entire window must ignore input, or `Some(rects)` for the exact interactive sub-regions.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn resolve_linux_input_shape_rects(
    input: DesktopPetOverlayHitTestInput<'_>,
) -> Option<Vec<InteractiveIntRect>> {
    if !input.visible || !input.enabled || input.input_locked {
        return Some(Vec::new());
    }
    if input.is_dragging {
        return None;
    }

    let regions = resolve_effective_regions(input);
    let mut rects = Vec::new();
    if let Some(tray) = regions.tray.and_then(rect_to_int_rect) {
        rects.push(tray);
    }
    if let Some(controls) = regions.controls.and_then(rect_to_int_rect) {
        rects.push(controls);
    }

    if let Some(mask) = input.mascot_hit_mask {
        let cell_w = regions.mascot.width.max(1.0) / (MASCOT_HIT_MASK_GRID_SIZE as f64);
        let cell_h = regions.mascot.height.max(1.0) / (MASCOT_HIT_MASK_GRID_SIZE as f64);
        for (gy, &row_bits) in mask.iter().enumerate() {
            if row_bits == 0 {
                continue;
            }
            let mut gx = 0usize;
            while gx < MASCOT_HIT_MASK_GRID_SIZE {
                if ((row_bits >> gx) & 1) == 0 {
                    gx += 1;
                    continue;
                }
                let start_gx = gx;
                while gx < MASCOT_HIT_MASK_GRID_SIZE && ((row_bits >> gx) & 1) == 1 {
                    gx += 1;
                }
                let span_rect = DesktopPetOverlayRelativeRectPayload {
                    x: regions.mascot.x + (start_gx as f64) * cell_w,
                    y: regions.mascot.y + (gy as f64) * cell_h,
                    width: ((gx - start_gx) as f64) * cell_w,
                    height: cell_h,
                };
                if let Some(int_rect) = rect_to_int_rect(span_rect) {
                    rects.push(int_rect);
                }
            }
        }
    } else if let Some(mascot) = rect_to_int_rect(regions.mascot) {
        rects.push(mascot);
    }

    Some(rects)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pet_overlay::measured_layout::DesktopPetOverlayMeasuredLayoutPlacement;

    fn sample_expanded_layout() -> DesktopPetOverlayMeasuredLayoutPayload {
        DesktopPetOverlayMeasuredLayoutPayload {
            window: DesktopPetOverlayRelativeRectPayload {
                x: 1612.0,
                y: 54.0,
                width: 276.0,
                height: 215.0,
            },
            tray: Some(DesktopPetOverlayRelativeRectPayload {
                x: 0.0,
                y: 0.0,
                width: 276.0,
                height: 83.0,
            }),
            controls: Some(DesktopPetOverlayRelativeRectPayload {
                x: 246.0,
                y: 95.0,
                width: 24.0,
                height: 24.0,
            }),
            mascot: DesktopPetOverlayRelativeRectPayload {
                x: 184.0,
                y: 115.0,
                width: 92.0,
                height: 100.0,
            },
            placement: DesktopPetOverlayMeasuredLayoutPlacement::TopEnd,
        }
    }

    fn center_body_mask() -> [u32; MASCOT_HIT_MASK_GRID_SIZE] {
        let mut mask = [0u32; MASCOT_HIT_MASK_GRID_SIZE];
        for row in 8..28 {
            mask[row] = 0x0FFF_FFF0;
        }
        mask
    }

    #[test]
    fn clicks_in_blank_space_beside_expanded_pet_pass_through_while_tray_controls_and_mascot_receive_input() {
        let layout = sample_expanded_layout();
        let mask = center_body_mask();
        let input = DesktopPetOverlayHitTestInput {
            visible: true,
            enabled: true,
            input_locked: false,
            expanded: true,
            is_dragging: false,
            window_width: 276.0,
            window_height: 215.0,
            layout: Some(&layout),
            mascot_hit_mask: Some(&mask),
        };

        // Empty 184x132 area to the left of the pet: must ignore cursor events for click-through.
        assert!(should_ignore_cursor_at_window_point(input, Some((80.0, 165.0))));
        // Gap between tray and pet outside controls: must click through.
        assert!(should_ignore_cursor_at_window_point(input, Some((120.0, 96.0))));
        // Transparent sky above the pet's head inside the mascot sprite box: must click through.
        assert!(should_ignore_cursor_at_window_point(input, Some((220.0, 120.0))));
        // Outside window entirely: remains click-through.
        assert!(should_ignore_cursor_at_window_point(input, None));

        // Open tray card: interactive.
        assert!(!should_ignore_cursor_at_window_point(input, Some((120.0, 40.0))));
        // Controls toggle button (including hit slop): interactive.
        assert!(!should_ignore_cursor_at_window_point(input, Some((242.0, 105.0))));
        // Opaque pet body: interactive.
        assert!(!should_ignore_cursor_at_window_point(input, Some((230.0, 175.0))));
    }

    #[test]
    fn active_drag_session_retains_cursor_events_and_locked_overlay_always_clicks_through() {
        let layout = sample_expanded_layout();
        let dragging = DesktopPetOverlayHitTestInput {
            visible: true,
            enabled: true,
            input_locked: false,
            expanded: true,
            is_dragging: true,
            window_width: 276.0,
            window_height: 215.0,
            layout: Some(&layout),
            mascot_hit_mask: None,
        };
        assert!(!should_ignore_cursor_at_window_point(dragging, Some((20.0, 180.0))));
        assert_eq!(resolve_linux_input_shape_rects(dragging), None);

        let locked = DesktopPetOverlayHitTestInput {
            input_locked: true,
            is_dragging: false,
            ..dragging
        };
        assert!(should_ignore_cursor_at_window_point(locked, Some((230.0, 175.0))));
        assert_eq!(resolve_linux_input_shape_rects(locked), Some(Vec::new()));
    }

    #[test]
    fn linux_input_shape_rects_exclude_blank_area_beside_pet() {
        let layout = sample_expanded_layout();
        let mask = center_body_mask();
        let rects = resolve_linux_input_shape_rects(DesktopPetOverlayHitTestInput {
            visible: true,
            enabled: true,
            input_locked: false,
            expanded: true,
            is_dragging: false,
            window_width: 276.0,
            window_height: 215.0,
            layout: Some(&layout),
            mascot_hit_mask: Some(&mask),
        })
        .expect("interactive overlay should build bounded input rects");

        let contains = |px: i32, py: i32| {
            rects.iter().any(|r| {
                px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height
            })
        };

        assert!(!contains(80, 165), "blank area next to pet must be outside Linux input region");
        assert!(!contains(220, 120), "transparent headroom above pet must be outside Linux input region");
        assert!(contains(120, 40), "tray card must be inside Linux input region");
        assert!(contains(252, 105), "controls button must be inside Linux input region");
        assert!(contains(230, 175), "pet body must be inside Linux input region");
    }
}
