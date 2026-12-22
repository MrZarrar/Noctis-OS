use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Placement {
    pub bounds: Rect,
    pub maximized: bool,
}

pub struct Monitor {
    pub work: Rect,
    pub primary: bool,
    pub minimum: (i32, i32),
}

fn overlap(a: Rect, b: Rect) -> i64 {
    let axis = |start: i32, size: i32, other: i32, other_size: i32| {
        ((i64::from(start) + i64::from(size)).min(i64::from(other) + i64::from(other_size))
            - i64::from(start.max(other)))
        .max(0)
    };
    axis(a.x, a.width, b.x, b.width) * axis(a.y, a.height, b.y, b.height)
}

pub fn restore(saved: Option<Placement>, monitors: &[Monitor]) -> Option<Placement> {
    let primary = monitors
        .iter()
        .find(|monitor| monitor.primary)
        .or(monitors.first())?;
    if let Some(saved) = saved {
        let rect = saved.bounds;
        let found = monitors
            .iter()
            .max_by_key(|monitor| overlap(rect, monitor.work));
        if let Some(monitor) = found.filter(|monitor| overlap(rect, monitor.work) > 0) {
            let work = monitor.work;
            let width = rect
                .width
                .clamp(monitor.minimum.0.min(work.width), work.width);
            let height = rect
                .height
                .clamp(monitor.minimum.1.min(work.height), work.height);
            return Some(Placement {
                bounds: Rect {
                    x: rect.x.clamp(work.x, work.x + work.width - width),
                    y: rect.y.clamp(work.y, work.y + work.height - height),
                    width,
                    height,
                },
                maximized: saved.maximized,
            });
        }
    }

    let work = primary.work;
    let width = (work.width * 88 / 100)
        .max(primary.minimum.0)
        .min(work.width);
    let height = (work.height * 88 / 100)
        .max(primary.minimum.1)
        .min(work.height);
    Some(Placement {
        bounds: Rect {
            x: work.x + (work.width - width) / 2,
            y: work.y + (work.height - height) / 2,
            width,
            height,
        },
        maximized: saved.is_some_and(|placement| placement.maximized),
    })
}

pub fn popout_size(requested: Option<(f64, f64)>) -> (f64, f64) {
    requested
        .filter(|(width, height)| {
            (320.0..=1920.0).contains(width) && (240.0..=1440.0).contains(height)
        })
        .unwrap_or((640.0, 720.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popout_uses_the_requested_size_when_sane() {
        assert_eq!(popout_size(Some((800.0, 600.0))), (800.0, 600.0));
        for bad in [
            None,
            Some((0.0, 720.0)),
            Some((640.0, 20_000.0)),
            Some((f64::NAN, 720.0)),
        ] {
            assert_eq!(popout_size(bad), (640.0, 720.0));
        }
    }

    const PRIMARY: Monitor = Monitor {
        work: Rect {
            x: 0,
            y: 0,
            width: 2000,
            height: 1000,
        },
        primary: true,
        minimum: (900, 620),
    };
    const OTHER: Monitor = Monitor {
        work: Rect {
            x: -1920,
            y: 40,
            width: 1920,
            height: 1000,
        },
        primary: false,
        minimum: (1125, 775),
    };

    #[test]
    fn starts_centered_on_the_primary_work_area() {
        assert_eq!(
            restore(None, &[OTHER, PRIMARY]),
            Some(Placement {
                bounds: Rect {
                    x: 120,
                    y: 60,
                    width: 1760,
                    height: 880
                },
                maximized: false,
            })
        );
    }

    #[test]
    fn restores_negative_coordinates_and_maximized_state() {
        let saved = Placement {
            bounds: Rect {
                x: -1800,
                y: 120,
                width: 1400,
                height: 810,
            },
            maximized: true,
        };
        assert_eq!(restore(Some(saved), &[OTHER, PRIMARY]), Some(saved));
        let fallback = restore(Some(saved), &[PRIMARY]).unwrap();
        assert_eq!(fallback.bounds, restore(None, &[PRIMARY]).unwrap().bounds);
        assert!(fallback.maximized);
    }

    #[test]
    fn clamps_partial_bounds_and_respects_scaled_minimums() {
        let saved = Placement {
            bounds: Rect {
                x: -2000,
                y: 20,
                width: 910,
                height: 640,
            },
            maximized: false,
        };
        assert_eq!(
            restore(Some(saved), &[OTHER, PRIMARY]).unwrap().bounds,
            Rect {
                x: -1920,
                y: 40,
                width: 1125,
                height: 775,
            }
        );
    }
}
