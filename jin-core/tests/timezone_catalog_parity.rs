#[test]
fn bundled_gui_catalog_exactly_matches_chrono_tz_variants() {
    let frontend: Vec<String> =
        serde_json::from_str(include_str!("../../jin-gui/src/lib/timezones/catalog.json"))
            .expect("timezone catalog must remain valid JSON");
    let core = chrono_tz::TZ_VARIANTS
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>();
    assert_eq!(frontend.len(), 597);
    assert_eq!(
        frontend.len(),
        frontend
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
    );
    assert_eq!(frontend, core);
}
