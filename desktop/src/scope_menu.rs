use serde::Deserialize;
use std::{collections::HashMap, sync::Mutex};
use tauri::{
    menu::{CheckMenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Manager, Wry,
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ScopeCommand {
    Histogram,
    Waveform,
    Parade,
    Vectorscope,
    R,
    G,
    B,
    YOnly,
    Scale,
}

use ScopeCommand::*;

impl ScopeCommand {
    fn key(self) -> &'static str {
        match self {
            Histogram => "histogram",
            Waveform => "waveform",
            Parade => "parade",
            Vectorscope => "vectorscope",
            R => "r",
            G => "g",
            B => "b",
            YOnly => "yOnly",
            Scale => "scale",
        }
    }

    fn id(self) -> String {
        format!("scope-{}", self.key())
    }

    fn label(self, japanese: bool, view: Self) -> &'static str {
        match (self, japanese) {
            (Histogram, false) => "Histogram",
            (Histogram, true) => "ヒストグラム",
            (Waveform, false) => "Waveform",
            (Waveform, true) => "波形モニター",
            (Parade, false) => "RGB Parade",
            (Parade, true) => "RGBパレード",
            (Vectorscope, false) => "Vectorscope",
            (Vectorscope, true) => "ベクトルスコープ",
            (R, false) => "Red Channel",
            (R, true) => "赤チャンネル",
            (G, false) => "Green Channel",
            (G, true) => "緑チャンネル",
            (B, false) => "Blue Channel",
            (B, true) => "青チャンネル",
            (YOnly, false) => "Y Only",
            (YOnly, true) => "輝度のみ",
            (Scale, false) if view == Histogram => "Expanded",
            (Scale, false) => "×5 MAG",
            (Scale, true) => match view {
                Histogram => "拡張表示",
                Vectorscope => "5倍拡大",
                _ => "暗部5倍拡大",
            },
        }
    }
}

const GROUPS: &[&[ScopeCommand]] = &[
    &[Histogram, Waveform, Parade, Vectorscope],
    &[R, G, B, YOnly],
    &[Scale],
];

pub(crate) type Shortcuts = HashMap<ScopeCommand, String>;

#[derive(Deserialize)]
struct Channels {
    r: bool,
    g: bool,
    b: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScopeMenuState {
    view: ScopeCommand,
    enabled: bool,
    can_select_all: bool,
    channels: Channels,
    y_only: bool,
    scale: bool,
}

#[derive(Default)]
pub(crate) struct Presentation(Mutex<PresentationState>);

#[derive(Default)]
struct PresentationState {
    snapshot: Option<ScopeMenuState>,
    japanese: bool,
    scale_shortcut: String,
}

impl PresentationState {
    fn scale_text(&self) -> String {
        let view = self.snapshot.as_ref().map_or(Histogram, |state| state.view);
        let label = Scale.label(self.japanese, view);
        if self.scale_shortcut.is_empty() {
            return label.to_owned();
        }
        super::native_menu_item_text(label, &self.scale_shortcut)
    }
}

impl ScopeMenuState {
    fn item_state(&self, command: ScopeCommand) -> (bool, bool) {
        let has_channels = matches!(self.view, Histogram | Waveform);
        let (available, checked) = match command {
            Histogram => (true, self.view == Histogram),
            Waveform | Parade | Vectorscope => (self.can_select_all, self.view == command),
            R => (has_channels && !self.y_only, self.channels.r),
            G => (has_channels && !self.y_only, self.channels.g),
            B => (has_channels && !self.y_only, self.channels.b),
            YOnly => (has_channels, self.y_only),
            Scale => (true, self.scale),
        };
        (self.enabled && available, checked)
    }
}

pub(crate) fn build(app: &impl Manager<Wry>) -> tauri::Result<Submenu<Wry>> {
    let menu = Submenu::with_id(app, "scope", "Scope", false)?;
    for (index, group) in GROUPS.iter().enumerate() {
        if index != 0 {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        for &command in *group {
            // The frontend handles keypad input, so labels never register native accelerators.
            menu.append(&CheckMenuItem::with_id(
                app,
                command.id(),
                command.label(false, Histogram),
                false,
                false,
                None::<&str>,
            )?)?;
        }
    }
    Ok(menu)
}

fn submenu(app: &AppHandle) -> Option<Submenu<Wry>> {
    app.menu()?
        .get("view")?
        .as_submenu()?
        .get("scope")?
        .as_submenu()
        .cloned()
}

fn item(menu: &Submenu<Wry>, command: ScopeCommand) -> Result<CheckMenuItem<Wry>, &'static str> {
    menu.get(&command.id())
        .and_then(|kind| kind.as_check_menuitem().cloned())
        .ok_or("native_menu_item_missing")
}

pub(crate) fn set_language(
    app: &AppHandle,
    japanese: bool,
    shortcuts: &Shortcuts,
) -> Result<(), String> {
    let menu = submenu(app).ok_or("native_menu_submenu_missing")?;
    menu.set_text(if japanese { "スコープ" } else { "Scope" })
        .map_err(menu_error)?;
    let scale_text = {
        let presentation = app.state::<Presentation>();
        let mut state = presentation
            .0
            .lock()
            .map_err(|_| "native_menu_update_failed")?;
        state.japanese = japanese;
        state.scale_shortcut = shortcuts.get(&Scale).cloned().unwrap_or_default();
        state.scale_text()
    };
    item(&menu, Scale)?
        .set_text(scale_text)
        .map_err(menu_error)?;
    for &command in GROUPS[..2].iter().copied().flatten() {
        let label = command.label(japanese, Histogram);
        let text = shortcuts.get(&command).map_or_else(
            || label.to_owned(),
            |shortcut| super::native_menu_item_text(label, shortcut),
        );
        item(&menu, command)?.set_text(text).map_err(menu_error)?;
    }
    Ok(())
}

fn menu_error(_: tauri::Error) -> &'static str {
    "native_menu_update_failed"
}

#[tauri::command]
pub(crate) fn set_native_scope_menu_state(
    app: AppHandle,
    state: Option<ScopeMenuState>,
) -> Result<(), String> {
    let menu = submenu(&app).ok_or("native_menu_submenu_missing")?;
    menu.set_enabled(state.as_ref().is_some_and(|state| state.enabled))
        .map_err(menu_error)?;
    for &command in GROUPS.iter().copied().flatten() {
        let (enabled, checked) = state
            .as_ref()
            .map_or((false, false), |state| state.item_state(command));
        let item = item(&menu, command)?;
        item.set_enabled(enabled).map_err(menu_error)?;
        item.set_checked(checked).map_err(menu_error)?;
    }
    let scale_text = {
        let presentation = app.state::<Presentation>();
        let mut current = presentation
            .0
            .lock()
            .map_err(|_| "native_menu_update_failed")?;
        current.snapshot = state;
        current.scale_text()
    };
    item(&menu, Scale)?
        .set_text(scale_text)
        .map_err(menu_error)
        .map_err(str::to_owned)
}

pub(crate) fn dispatch(app: &AppHandle, id: &str) {
    let Some(command) = GROUPS
        .iter()
        .copied()
        .flatten()
        .copied()
        .find(|command| command.id() == id)
    else {
        return;
    };
    let (enabled, checked) = app
        .state::<Presentation>()
        .0
        .lock()
        .ok()
        .and_then(|state| {
            state
                .snapshot
                .as_ref()
                .map(|snapshot| snapshot.item_state(command))
        })
        .unwrap_or((false, false));
    if let Some(item) = submenu(app).and_then(|menu| item(&menu, command).ok()) {
        // Windows flips a check before queueing this event. Restore the latest frontend
        // snapshot even if the command is a no-op or another snapshot arrived meanwhile.
        let _ = item.set_checked(checked);
    }
    if enabled {
        super::dispatch_main_event(app, &format!("genzoroom:{id}"));
    }
}

#[cfg(test)]
mod native_menu_tests {
    use super::*;

    #[test]
    fn scope_groups_keep_the_view_channel_and_scale_order() {
        let ids: Vec<Vec<_>> = GROUPS
            .iter()
            .map(|group| group.iter().map(|command| command.id()).collect())
            .collect();
        assert_eq!(
            ids,
            [
                [
                    "scope-histogram",
                    "scope-waveform",
                    "scope-parade",
                    "scope-vectorscope"
                ]
                .as_slice(),
                ["scope-r", "scope-g", "scope-b", "scope-yOnly"].as_slice(),
                ["scope-scale"].as_slice(),
            ]
        );
        assert_eq!(
            GROUPS[..2]
                .iter()
                .copied()
                .flatten()
                .map(|command| command.label(false, Histogram))
                .collect::<Vec<_>>(),
            [
                "Histogram",
                "Waveform",
                "RGB Parade",
                "Vectorscope",
                "Red Channel",
                "Green Channel",
                "Blue Channel",
                "Y Only"
            ]
        );
        assert_eq!(
            GROUPS[..2]
                .iter()
                .copied()
                .flatten()
                .map(|command| command.label(true, Histogram))
                .collect::<Vec<_>>(),
            [
                "ヒストグラム",
                "波形モニター",
                "RGBパレード",
                "ベクトルスコープ",
                "赤チャンネル",
                "緑チャンネル",
                "青チャンネル",
                "輝度のみ"
            ]
        );
    }

    fn snapshot(view: &str) -> ScopeMenuState {
        serde_json::from_value(serde_json::json!({
            "view": view, "enabled": true, "canSelectAll": true,
            "channels": { "r": true, "g": false, "b": true },
            "yOnly": true, "scale": true
        }))
        .unwrap()
    }

    #[test]
    fn scope_projection_uses_the_frontend_selection_and_availability() {
        let mut state = snapshot("waveform");
        assert_eq!(
            GROUPS[0]
                .iter()
                .map(|&command| state.item_state(command))
                .collect::<Vec<_>>(),
            [(true, false), (true, true), (true, false), (true, false)]
        );
        assert_eq!(state.item_state(R), (false, true));
        assert_eq!(state.item_state(G), (false, false));
        assert_eq!(state.item_state(YOnly), (true, true));
        assert_eq!(state.item_state(Scale), (true, true));

        state.y_only = false;
        assert_eq!(state.item_state(R), (true, true));
        assert_eq!(state.item_state(G), (true, false));
        for view in [Parade, Vectorscope] {
            state.view = view;
            assert_eq!(state.item_state(view), (true, true));
            assert_eq!(state.item_state(R), (false, true));
            assert_eq!(state.item_state(YOnly), (false, false));
            assert_eq!(state.item_state(Scale), (true, true));
        }

        state.view = Histogram;
        state.can_select_all = false;
        assert_eq!(
            GROUPS[0]
                .iter()
                .map(|&command| state.item_state(command))
                .collect::<Vec<_>>(),
            [(true, true), (false, false), (false, false), (false, false)]
        );
        state.enabled = false;
        assert!(GROUPS
            .iter()
            .copied()
            .flatten()
            .all(|&command| !state.item_state(command).0));
    }

    #[test]
    fn scope_scale_label_tracks_locale_view_and_frontend_shortcut_text() {
        let mut state = PresentationState {
            japanese: true,
            scale_shortcut: "Keypad decimal".to_owned(),
            ..Default::default()
        };
        assert_eq!(state.scale_text(), "拡張表示\tKeypad decimal");
        for (view, label) in [
            ("histogram", "拡張表示"),
            ("waveform", "暗部5倍拡大"),
            ("parade", "暗部5倍拡大"),
            ("vectorscope", "5倍拡大"),
        ] {
            state.snapshot = Some(snapshot(view));
            assert_eq!(state.scale_text(), format!("{label}\tKeypad decimal"));
            state.japanese = false;
            let english = if view == "histogram" {
                "Expanded"
            } else {
                "×5 MAG"
            };
            assert_eq!(state.scale_text(), format!("{english}\tKeypad decimal"));
            state.japanese = true;
        }
        state.snapshot = None;
        assert_eq!(state.scale_text(), "拡張表示\tKeypad decimal");
    }
}
