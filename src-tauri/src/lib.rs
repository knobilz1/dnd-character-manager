mod claude_usage;
mod background_gen;
mod campaign;
mod cli_provider;
mod dm;
mod local_llm;
mod maplog;
mod oauth;
mod pack_profile;
mod srd_monsters;
mod party_listener;
mod terrain;
mod tile_library;
mod tts;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_updater::Builder::new().build())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_http::init())
    .plugin(tauri_plugin_opener::init())
    .manage(dm::DmTurnControl::default())
    .manage(tile_library::TileLibraryState::default())
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      oauth::start_oauth_server,
      oauth::get_fresh_access_token,
      oauth::clear_google_token,
      background_gen::generate_character_background,
      claude_usage::claude_usage,
      dm::ask_dm,
      dm::dm_fallback_engine,
      dm::ask_dm_engine,
      dm::warmup_dm_session,
      dm::check_claude_auth,
      dm::connect_claude,
      dm::install_claude_cli,
      dm::engine_auth_state,
      dm::install_engine_cli,
      dm::connect_engine,
      dm::begin_engine_login,
      dm::submit_login_code,
      dm::launch_engine_login_console,
      dm::gemini_cred_present,
      dm::login_in_app,
      dm::take_captured_login_code,
      dm::cancel_dm_turn,
      local_llm::ask_dm_local,
      local_llm::end_local_dm_session,
      local_llm::list_local_llm_models,
      local_llm::set_ingestion_provider,
      local_llm::set_ingestion_engine,
      party_listener::start_party_listener,
      party_listener::party_listener_port,
      party_listener::party_listener_pin,
      party_listener::set_remote_control,
      party_listener::set_roll_call_state,
      party_listener::release_table_controller,
      party_listener::table_controller_holder,
      party_listener::set_party_pin_required,
      party_listener::party_pin_required,
      party_listener::set_console_listening,
      party_listener::local_lan_ip,
      party_listener::respond_to_player_turn,
      party_listener::push_narration,
      party_listener::set_broadcast_map,
      party_listener::clear_broadcast_map,
      party_listener::set_broadcast_initiative,
      party_listener::clear_broadcast_initiative,
      party_listener::present_players,
      party_listener::set_proxy_assignments,
      party_listener::set_shared_characters,
      party_listener::queue_sheet_update,
      campaign::list_campaigns,
      campaign::set_campaigns_archived,
      campaign::delete_campaigns,
      campaign::create_campaign,
      campaign::export_campaign,
      campaign::import_campaign,
      campaign::establish_campaign_lore,
      campaign::update_campaign_lore,
      campaign::read_campaign_lore,
      campaign::read_campaign_notes,
      campaign::save_campaign_notes,
      campaign::read_campaign_memory,
      campaign::read_campaign_flagged_facts,
      campaign::append_session_recap,
      campaign::digest_session,
      campaign::read_session_record,
      campaign::append_memory_note,
      campaign::read_battle_mode,
      campaign::set_battle_mode,
      campaign::read_active_battle,
      campaign::save_active_battle,
      campaign::append_entity_fact,
      campaign::append_location_fact,
      campaign::upsert_party_member,
      campaign::resolve_flagged_fact,
      campaign::set_npc_voice,
      campaign::read_npc_voices,
      campaign::campaign_archetype_voice_count,
      campaign::sync_dm_rules,
      campaign::log_voice_debug,
      campaign::reconcile_npc_voices,
      campaign::reconcile_campaign_hooks,
      campaign::read_campaign_entities,
      campaign::read_campaign_locations,
      campaign::compact_campaign_memory,
      campaign::compact_campaign_knowledge,
      campaign::invalidate_session_plan,
      campaign::extract_module_text,
      campaign::chapterize_and_import_module,
      campaign::get_module_chapters,
      campaign::list_campaign_modules,
      campaign::set_active_module,
      campaign::set_current_chapter,
      campaign::read_campaign_plan,
      campaign::run_plan_check,
      campaign::resolve_chapter_section,
      campaign::read_cached_session_plan,
      campaign::suggest_session_plan,
      campaign::regenerate_session_plan,
      campaign::read_cached_session_zero,
      campaign::suggest_session_zero,
      campaign::list_party_members,
      campaign::remove_party_member,
      campaign::read_last_session_recap,
      campaign::reconcile_module_decisions,
      campaign::read_module_decisions,
      campaign::read_chapter_text,
      campaign::generate_battle_map,
      campaign::regenerate_one_plan_map,
      campaign::list_battle_maps,
      campaign::read_battle_map,
      campaign::save_battle_map,
      campaign::get_map_tiles,
      campaign::reresolve_map_tiles,
      campaign::revise_battle_map,
      campaign::read_table_positions,
      party_listener::release_table_camera,
      party_listener::set_table_photos,
      party_listener::table_camera_holder,
      party_listener::request_table_photo,
      terrain::read_terrain_catalog,
      terrain::save_terrain_catalog,
      tile_library::import_tile_library,
      tile_library::repoint_tile_library,
      tile_library::get_tile_library_summary,
      tile_library::profile_tile_library,
      tile_library::get_pack_profile,
      tile_library::get_pack_profile_overrides,
      tile_library::save_pack_profile_overrides,
      tile_library::audit_tile_library,
      tile_library::import_tile_overrides,
      tile_library::search_tile_catalog,
      tts::speak_text,
      tts::warmup_tts,
      tts::probe_cuda,
      tts::probe_gpu_memory,
      tts::set_tts_engine,
      tts::f5_runtime_installed,
      tts::install_f5_runtime,
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
