# Wires the Swift sources, alarm sound resources, and TimeBlockWidget
# extension target into App.xcodeproj, and registers TimeBlockBridgePlugin in
# capacitor.config.json
# (`cap sync`/`cap update` regenerate packageClassList from node_modules
# plugins only, wiping the entry). Idempotent — safe to re-run (e.g. after
# `npx cap add ios` regenerates the project). Requires `gem install xcodeproj`.
#   ruby ios/setup-targets.rb
require 'xcodeproj'
require 'json'

ROOT = File.expand_path('App', __dir__)
PROJECT = File.join(ROOT, 'App.xcodeproj')
APP_BUNDLE_ID = 'day.timeblock.app'
WIDGET_NAME = 'TimeBlockWidget'

project = Xcodeproj::Project.open(PROJECT)
app = project.targets.find { |t| t.name == 'App' } or abort 'App target missing'
app_group = project.main_group['App']

def add_source(target, group, file)
  ref = group.files.find { |f| f.display_name == file } || group.new_file(file)
  target.source_build_phase.add_file_reference(ref) unless
    target.source_build_phase.files_references.include?(ref)
  ref
end

def add_resource(target, group, file)
  ref = group.files.find { |f| f.display_name == file } || group.new_file(file)
  target.resources_build_phase.add_file_reference(ref) unless
    target.resources_build_phase.files_references.include?(ref)
  ref
end

# --- app target: plugin + shared sources -------------------------------------
add_source(app, app_group, 'TimeBlockBridgePlugin.swift')
add_source(app, app_group, 'BackgroundWorkController.swift')
add_source(app, app_group, 'LiveActivityEndOutbox.swift')
add_source(app, app_group, 'LiveActivityLineage.swift')
add_source(app, app_group, 'LiveActivityStartRecovery.swift')
add_source(app, app_group, 'LibrarySoundSync.swift')
add_source(app, app_group, 'AlarmSyncPlan.swift')
shared = project.main_group.find_subpath('Shared') ||
         project.main_group.new_group('Shared', 'Shared')
shared_refs = %w[
  WidgetSnapshotStore.swift
  TimeBlockActivityAttributes.swift
  TimeBlockAlarmStore.swift
  TimeBlockAlarmIntents.swift
  PlanTimeline.swift
  WidgetRenderPlan.swift
  AlarmDiagJournal.swift
].map do |f|
  add_source(app, shared, f)
end
sounds_group = app_group.find_subpath('Sounds') ||
               app_group.new_group('Sounds', 'Sounds')
sounds_dir = File.join(ROOT, 'App', 'Sounds')
if File.directory?(sounds_dir)
  Dir.children(sounds_dir).grep(/\.caf\z/).sort.each do |f|
    add_resource(app, sounds_group, f)
  end
end
add_resource(app, app_group, 'PrivacyInfo.xcprivacy')
app_group.new_file('App.entitlements') unless
  app_group.files.any? { |f| f.display_name == 'App.entitlements' }
app.build_configurations.each do |c|
  c.build_settings.merge!(
    'CODE_SIGN_ENTITLEMENTS' => 'App/App.entitlements',
    'TARGETED_DEVICE_FAMILY' => '1,2',
  )
end

# --- widget extension target --------------------------------------------------
widget = project.targets.find { |t| t.name == WIDGET_NAME }
unless widget
  widget = project.new_target(:app_extension, WIDGET_NAME, :ios, '18.0')
end
wg = project.main_group.find_subpath(WIDGET_NAME) ||
     project.main_group.new_group(WIDGET_NAME, WIDGET_NAME)
%w[
  TimeBlockWidgetBundle.swift
  TimeBlockWidget.swift
  TimeBlockIntents.swift
  TimeBlockLiveActivity.swift
  TimeBlockAlarmLiveActivity.swift
].each { |f| add_source(widget, wg, f) }
shared_refs.each do |ref|
  widget.source_build_phase.add_file_reference(ref) unless
    widget.source_build_phase.files_references.include?(ref)
end
%w[Info.plist TimeBlockWidget.entitlements].each do |f|
  wg.new_file(f) unless wg.files.any? { |r| r.display_name == f }
end
marketing_version =
  widget.build_configurations.map { |c| c.build_settings['MARKETING_VERSION'] }.find { |v| v && !v.empty? } ||
  app.build_configurations.map { |c| c.build_settings['MARKETING_VERSION'] }.find { |v| v && !v.empty? } ||
  '1.0'
widget.build_configurations.each do |c|
  c.build_settings.merge!(
    'INFOPLIST_FILE' => "#{WIDGET_NAME}/Info.plist",
    'PRODUCT_BUNDLE_IDENTIFIER' => "#{APP_BUNDLE_ID}.widget",
    'PRODUCT_NAME' => '$(TARGET_NAME)',
    'IPHONEOS_DEPLOYMENT_TARGET' => '18.0',
    'SWIFT_VERSION' => '5.0',
    'SWIFT_EMIT_LOC_STRINGS' => 'YES',
    'TARGETED_DEVICE_FAMILY' => '1,2',
    'CODE_SIGN_STYLE' => 'Automatic',
    'CODE_SIGN_ENTITLEMENTS' => "#{WIDGET_NAME}/#{WIDGET_NAME}.entitlements",
    'CURRENT_PROJECT_VERSION' => '1',
    'MARKETING_VERSION' => marketing_version,
    'GENERATE_INFOPLIST_FILE' => 'NO',
    'SKIP_INSTALL' => 'YES',
    'LD_RUNPATH_SEARCH_PATHS' => [
      '$(inherited)',
      '@executable_path/Frameworks',
      '@executable_path/../../Frameworks',
    ],
  )
end

# --- embed + dependency -------------------------------------------------------
unless app.copy_files_build_phases.any? { |p|
         p.symbol_dst_subfolder_spec == :plug_ins ||
         p.files.any? { |f| f.file_ref == widget.product_reference } }
  embed = app.new_copy_files_build_phase('Embed App Extensions')
  embed.symbol_dst_subfolder_spec = :plug_ins
  bf = embed.add_file_reference(widget.product_reference)
  bf.settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
end
app.add_dependency(widget) unless app.dependencies.any? { |d| d.target == widget }

# --- unit test target ---------------------------------------------------------
# XCTest coverage intentionally focuses on iOS-specific data/behavior seams
# (snapshot contracts, rollover selection, alarm persistence, Live Activity
# lineage/outboxes), not SwiftUI layout or OS delivery behavior.
TEST_TARGET_NAME = 'AppTests'
tests = project.targets.find { |t| t.name == TEST_TARGET_NAME }
unless tests
  tests = project.new_target(:unit_test_bundle, TEST_TARGET_NAME, :ios, '18.0')
end
tests.add_dependency(app) unless tests.dependencies.any? { |d| d.target == app }
test_group = project.main_group.find_subpath(TEST_TARGET_NAME) ||
             project.main_group.new_group(TEST_TARGET_NAME, TEST_TARGET_NAME)
%w[
  TestFixtures.swift
  BackgroundWorkControllerTests.swift
  WidgetSnapshotStoreTests.swift
  TimeBlockAlarmStoreTests.swift
  PlanTimelineTests.swift
  LiveActivityLineageTests.swift
  LiveActivityEndOutboxTests.swift
  LiveActivityStartRecoveryTests.swift
  LibrarySoundSyncTests.swift
  AlarmSyncPlanTests.swift
  WidgetRenderPlanTests.swift
  AlarmDiagJournalTests.swift
].each { |f| add_source(tests, test_group, f) }
tests.build_configurations.each do |c|
  c.build_settings.merge!(
    'ALWAYS_EMBED_SWIFT_STANDARD_LIBRARIES' => 'YES',
    'BUNDLE_LOADER' => '$(TEST_HOST)',
    'CODE_SIGN_STYLE' => 'Automatic',
    'CURRENT_PROJECT_VERSION' => '1',
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'IPHONEOS_DEPLOYMENT_TARGET' => '18.0',
    'LD_RUNPATH_SEARCH_PATHS' => [
      '$(inherited)',
      '@executable_path/Frameworks',
      '@loader_path/Frameworks',
    ],
    'MARKETING_VERSION' => '1.0',
    'PRODUCT_BUNDLE_IDENTIFIER' => "#{APP_BUNDLE_ID}.tests",
    'PRODUCT_NAME' => '$(TARGET_NAME)',
    'SWIFT_VERSION' => '5.0',
    'TARGETED_DEVICE_FAMILY' => '1,2',
    'TEST_HOST' => '$(BUILT_PRODUCTS_DIR)/App.app/App',
    'TEST_TARGET_NAME' => 'App',
  )
end

# A shared scheme is required for headless `xcodebuild test`: the auto-created
# App scheme builds the app but does not reliably discover the test bundle.
# XCScheme.new starts from the xcodeproj gem's template, which hardcodes
# LastUpgradeVersion=1500 — preserve the committed value so re-running this
# script doesn't flap the scheme in git.
scheme_path = File.join(PROJECT, 'xcshareddata', 'xcschemes', 'App.xcscheme')
existing_scheme = File.read(scheme_path) if File.exist?(scheme_path)
last_upgrade = existing_scheme&.match(/LastUpgradeVersion = "(\d+)"/)&.captures&.first
scheme = Xcodeproj::XCScheme.new
scheme.configure_with_targets(app, tests, launch_target: true)
scheme.save_as(PROJECT, 'App')
if last_upgrade
  xml = File.read(scheme_path)
  File.write(scheme_path, xml.sub(/LastUpgradeVersion = "\d+"/, %(LastUpgradeVersion = "#{last_upgrade}")))
end

# --- capacitor.config.json: register the app-target plugin -------------------
config_json = File.join(ROOT, 'App', 'capacitor.config.json')
cap_config = JSON.parse(File.read(config_json))
cap_config['packageClassList'] ||= []
unless cap_config['packageClassList'].include?('TimeBlockBridgePlugin')
  cap_config['packageClassList'] << 'TimeBlockBridgePlugin'
  File.write(config_json, JSON.pretty_generate(cap_config, indent: "\t") + "\n")
end

project.save
puts 'OK — App target + TimeBlockWidget extension wired.'
