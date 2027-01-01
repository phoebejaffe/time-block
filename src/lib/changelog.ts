/**
 * The user-facing changelog behind "What's new".
 *
 * Writing entries: `feature` is a user-facing change — a short bold
 * `title` plus explanatory `text`. `fix` is a single untitled line under a
 * small "Fixed" heading. Follow the user-facing copy rules in `AGENTS.md`,
 * with this voice for What's new:
 *
 * - Sound like a polished consumer product: confident, warm, and concise.
 *   Never cute or salesy.
 * - Titles name the outcome in a few scannable words. Text leads with what
 *   someone can do or see, then adds only the detail needed to understand
 *   or try it. Simple changes need one sentence; complex changes can use
 *   two short sentences, rarely three. Keep one idea per sentence.
 * - Describe user-visible behavior, not implementation machinery. Name
 *   visible controls and user concepts. Leave out retry counts, internal
 *   sync state, ownership details, and other mechanics unless the person
 *   can act on them.
 * - Fixes say what now works in one line. Prefer the visible result over
 *   the root cause.
 * - Once an entry ships, its title is part of the unread fingerprint.
 *   Body-copy edits do not re-light the unread dot; title edits do. Keep
 *   the title when polishing an old entry unless re-notifying is deliberate.
 *
 * Good feature copy:
 *   title: 'Faster, more reliable calendar sync'
 *   text: 'Automatic sync updates only what changed, waits while you edit, and resumes after interruptions.'
 *
 * Good fix copy:
 *   text: 'Run alarms now restore more reliably after reopening the app.'
 *
 * Dense copy to avoid:
 *   'Automatic calendar sync now updates only the calendar events that changed, waits a little longer while you edit, and can finish an in-progress update after you leave the iPhone app.'
 * That packs several facts into one sentence and exposes mechanics. Split
 * useful outcomes into short sentences, and drop details that do not change
 * what someone understands or does.
 *
 * When several commits land on the same feature or fix, fold them into one
 * entry instead of listing every iteration — including bundling a handful
 * of small usability tweaks into one "polish" feature.
 */
export type ChangelogEntry = {
  /** Local calendar date the change shipped (`YYYY-MM-DD`). */
  date: string
  /**
   * `feature` renders with a bold title and copy below; `fix` renders
   * smaller under a "Fixed" heading within the same section.
   */
  kind: 'feature' | 'fix'
  /** Bold heading line — features should have one; fixes stay untitled. */
  title?: string
  text: string
}

/** Newest first. */
export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  {
    date: '2027-01-01',
    kind: 'feature',
    title: 'Run multiple plans at once',
    text: 'Start another plan while one is already running. Each plan keeps its own run card, alarms, and Live Activity, and finished runs clean themselves up automatically.',
  },
  {
    date: '2027-01-01',
    kind: 'fix',
    text: 'Google sign-in now opens reliably in mobile browsers.',
  },
  {
    date: '2027-01-01',
    kind: 'fix',
    text: 'Early end status now reads “Ended at …” without repeating “early.”',
  },
  {
    date: '2026-12-31',
    kind: 'fix',
    text: 'Alarm status now uses your device name when available, warns clearly when alarms are not armed here, and no longer offers to move alarms after the last one has run.',
  },
  {
    date: '2026-12-31',
    kind: 'fix',
    text: 'Runs now auto-end reliably when you open Time Block on another device, and alarms past the auto-end cutoff show that they won’t ring.',
  },
  {
    date: '2026-12-31',
    kind: 'fix',
    text: 'Problem reports now capture clearer evidence of what happened when an alarm did not fire.',
  },
  {
    date: '2026-12-30',
    kind: 'fix',
    text: 'Automatic calendar sync now resumes reliably after closing a block editor with Done.',
  },
  {
    date: '2026-12-30',
    kind: 'fix',
    text: 'Problem-report diagnostics now preserve repeat counts and key Live Activity failure details without storing the full plan payload.',
  },
  {
    date: '2026-12-29',
    kind: 'fix',
    text: 'Running-plan Live Activities now clean up stale duplicates more reliably and retry startup failures gradually instead of in a rapid loop.',
  },
  {
    date: '2026-12-29',
    kind: 'fix',
    text: 'Deleting your account now also permanently removes the support tickets filed from your problem reports.',
  },
  {
    date: '2026-12-29',
    kind: 'fix',
    text: 'Live Activity updates now arm more reliably if you leave the iPhone app right after starting a run.',
  },
  {
    date: '2026-12-29',
    kind: 'feature',
    title: 'Start upcoming plans early',
    text: 'Open a future plan\'s ··· menu and choose Start plan. You can start tomorrow morning\'s plan tonight, and the blocks stay at their planned times.',
  },
  {
    date: '2026-12-28',
    kind: 'feature',
    title: 'Save blocks from plans to the block library',
    text: 'Save a plan block to the exact spot you choose in your library. Open its menu, expand a folder, then click the blue line in the list. The library is also one tap away at the bottom of the plan list.',
  },
  {
    date: '2026-12-28',
    kind: 'feature',
    title: 'Finished runs tidy themselves up',
    text: 'When a running plan ends automatically, its card collapses so finished runs stay out of the way.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Countdown timers now read 4:32 instead of 04:32 when under 10 minutes remain.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Toast messages now include a small ×, so you can dismiss them right away.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Google sign-in now uses one permission screen for the calendar access Time Block needs to show events and add or update plans.',
  },
  {
    date: '2026-12-28',
    kind: 'feature',
    title: 'Neutral dark mode',
    text: 'Dark mode now uses neutral gray surfaces and a cooler background across cards, menus, borders, and the calendar grid.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Returning to Time Block now brings the calendar back to the current time without changing your zoom.',
  },
  {
    date: '2026-12-28',
    kind: 'feature',
    title: 'Running blocks stay in view',
    text: 'During a run, the current block stays centered while still giving you room to scroll or edit.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'On desktop, running plans now stay visible above the bottom run bar, and the compact bar has a subtler shadow.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'The rename-plan check button is easier to read, and the pencil sits closer to the plan name.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'Colors now preview as you move through the picker. Done keeps the color; Cancel restores the previous one.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'Automatic sync now updates only what changed, waits while you finish editing, and resumes automatically after interruptions.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'More run context on phones',
    text: 'The expanded run view on phones now shows two previous blocks and four upcoming blocks, matching desktop. Rows fade as they move farther from the current block.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Clearer run start and finish states',
    text: 'Before the first block begins, the expanded run view shows “Plan starting in” with the time remaining. Finished runs now use consistent completion wording on desktop and mobile.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Desktop runs match the phone',
    text: 'Opening a running plan on desktop now uses the phone layout, scaled for the larger screen: a big countdown ring, nearby blocks, progress, and large controls.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Enter custom blocks back-to-back',
    text: 'While creating a custom block, press ⌘Return (Ctrl+Return on Windows or Linux) to save it and open the next blank block.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Rename plans in place',
    text: 'Tap the pencil beside a plan name to edit it in place. Press Return or tap the check button to save.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'Blocks without a title now appear as italic “untitled” instead of leaving a blank space.',
  },
  {
    date: '2026-12-26',
    kind: 'feature',
    title: 'Archived plans in the menu',
    text: 'Open Menu › Archived plans to search, organize, and duplicate archived plans without scrolling to the bottom of the plan list. On the web, Reload app now sits above Sign out.',
  },
  {
    date: '2026-12-25',
    kind: 'feature',
    title: 'Swipe plans to archive',
    text: 'On touch screens, swipe left on a collapsed plan to reveal Archive. Tap Archive or keep swiping; Undo can bring it back. The same swipe deletes a plan inside Archived plans.',
  },
  {
    date: '2026-12-22',
    kind: 'feature',
    title: 'Running plans stay in view',
    text: 'Open Time Block during a run and the plan list scrolls to it, so its controls are ready when you return.',
  },
  {
    date: '2026-12-21',
    kind: 'feature',
    title: 'Easier run controls',
    text: 'Tap the top of the expanded run view to collapse it. On iPhone, mute one alarm or all alarms without leaving the view. The compact phone run bar now uses a cleaner gray background.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'Automatic sync now recovers after a connection drop, retrying when you return or reconnect instead of showing a warning right away.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'Report a problem no longer shows your email address after sending. Replies still go to your account email.',
  },
  {
    date: '2026-12-21',
    kind: 'feature',
    title: 'Report problems with screenshots or videos',
    text: 'Menu › Report a problem now lets you describe what happened, attach screenshots or a screen recording, and send without leaving the app. Logs, diagnostics, and attachments delete automatically after seven days; the summary and description from your report may be kept for longer. You can include diagnostics to help reproduce the problem, or turn them off before sending.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'If a run takes a moment to reappear after reopening, its alarms and mute settings now catch up with it.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'Reopening Time Block during a run now keeps the plan running. Live Activity also starts more reliably when a plan has several alarms.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'Zooming the calendar now keeps the same time under your pointer or fingers, even during quick repeated zooms.',
  },
  {
    date: '2026-12-20',
    kind: 'feature',
    title: 'Clearer days past midnight',
    text: 'When a plan continues past midnight, stronger orange or blue shading now marks the extra hours. The adjacent weekday appears sideways instead of the old direction arrows.',
  },
  {
    date: '2026-12-19',
    kind: 'fix',
    text: 'Clicking a plan time in a browser now selects the whole value, so typing a replacement like 12:15 updates it directly.',
  },
  {
    date: '2026-12-19',
    kind: 'feature',
    title: 'Clearer alarm warnings',
    text: 'The block editor now warns when an alarm would fire after its plan ends. Alarm summaries turn orange when an alarm needs attention.',
  },
  {
    date: '2026-12-19',
    kind: 'feature',
    title: 'A ready-made block library',
    text: 'The library now starts with Morning, Work, and Evening categories filled with reusable everyday blocks. Edit, reorder, or delete them to make it yours.',
  },
  {
    date: '2026-12-19',
    kind: 'fix',
    text: 'Automatic calendar sync now resumes after dragging or reordering blocks.',
  },
  {
    date: '2026-12-19',
    kind: 'fix',
    text: 'Duration changes in the block editor now apply as you type or use the arrow keys. Automatic calendar sync updates after a short pause.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'Edits from your other devices now show up more reliably.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'Updating a plan on Google Calendar no longer removes events that were added from another device.',
  },
  {
    date: '2026-12-18',
    kind: 'feature',
    title: 'Calendar can follow plan edits automatically',
    text: 'Turn on “Keep calendar up to date with this plan” when adding or updating a plan, and later block edits update the same calendar events automatically. You can make this the default in Settings › Calendars, or reopen the plan’s calendar button to retry a sync or turn it off.',
  },
  {
    date: '2026-12-18',
    kind: 'feature',
    title: 'A clearer first look at Time Block',
    text: 'The homepage now explains how to plan backward, run the plan, and adjust when things take longer. A live demo lets you drag and edit as you read.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'Time Block no longer says a calendar change failed when the change actually succeeded.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'If your synced plans can’t be loaded, Time Block keeps the current plan instead of replacing it with a default.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'Calendar updates now recognize existing Time Block events more reliably and remove duplicates left by overlapping updates.',
  },
  {
    date: '2026-12-18',
    kind: 'feature',
    title: 'Pin a plan to a past day',
    text: 'Choose a past day when you need to update an earlier plan on Google Calendar. The day picker warns first, and the plan stays pinned until you unpin it.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Calendar updates no longer create duplicates or restore removed events if the app closes or the connection drops mid-update.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Calendar updates now recognize events saved from your other devices, avoiding duplicates.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The calendar now shows an unpinned plan only on the day shown beside it in the plan list.',
  },
  {
    date: '2026-12-17',
    kind: 'feature',
    title: 'Delete your account from Settings',
    text: 'Permanently delete your Time Block account and synced data from Settings after confirming your Google sign-in. If cleanup is interrupted, you can safely retry. Google Calendar events remain in your Google account.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The mobile run strip now shows progress and live status more clearly.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Running schedule controls now align more cleanly. Goal shows only a small day offset when it falls on another day, and the pinned-day icon is quieter.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Late running-plan status now uses clear red text without a surrounding box.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Plan timing controls now use consistent text styling, compact actions, and clearer spacing.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Block rows are slightly more compact, leaving more room in the plan list.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Running plan controls are more compact and easier to scan. On-time status is shorter, and block rows no longer cover status in short plans.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Long plans now use more of the available height before their block lists scroll.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The collapsed run bar no longer shows “0 alarms set” after a run’s last alarm has passed.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Finished runs no longer leave outdated Live Activities in Notification Center. Long runs also hand off to a fresh activity on schedule.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The iPhone Live Activity now keeps text readable across appearance changes, including on the Always-On display.',
  },
  {
    date: '2026-12-17',
    kind: 'feature',
    title: 'Plans and calendar share the phone screen',
    text: 'On phones, drag the divider to resize plans and calendar, or pull it down to hide the calendar. A floating Calendar button brings it back. Running plans show color-coded progress in a slim strip, and tall plans use more of the screen before scrolling. The Add/Update calendar button now sits beside Library block and Custom.',
  },
  {
    date: '2026-12-17',
    kind: 'feature',
    title: 'A clearer guide for getting started',
    text: 'How Time Block works now explains blocks, plan timing, and running a plan in plain language, with interactive examples to try. A floating getting-started prompt makes the guide easier to find.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'The iPhone widget now advances unpinned plans to their next day after the current one ends, even when Time Block stays closed.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Ending a run now turns off its iPhone alarms and Live Activity even if the app closes or the network drops. If Time Block cannot tell whether alarms are still active, it says they aren’t armed instead of turning them back on silently.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Browsing the calendar no longer changes which day an unpinned plan updates on Google Calendar. Add, update, and delete actions use the date shown beside the plan.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'The Text size slider in Settings now labels every stop with its percentage.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Regular calendar time labels no longer show day arrows. Those markers now appear only in the extra overnight hours.',
  },
  {
    date: '2026-12-16',
    kind: 'feature',
    title: 'Overnight plans stay on both days',
    text: 'In Day view, an enabled overnight plan now continues through midnight. Scroll past either end of the day to follow it, with previous-day hours tinted orange and next-day hours blue. Timed Google Calendar events appear in those extra hours.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Alarm ticks now appear on the Live Activity progress ring, including alarms set for the exact end of a block.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Starting a run now warns only if alarms won’t run on this device.',
  },
  {
    date: '2026-12-16',
    kind: 'feature',
    title: 'Open a run from the Live Activity',
    text: 'Tap your Live Activity on the Lock Screen or Dynamic Island to open the running plan’s live view in Time Block.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Custom colors no longer apply before you finish picking. Done keeps the new color; Cancel keeps the previous one.',
  },
  {
    date: '2026-12-15',
    kind: 'feature',
    title: 'A slimmer run bar',
    text: 'The compact run bar now shows only the next upcoming block, leaving more room for the calendar. “I’m delayed” sits beside Intended End as a compact chip, and on-time runs show a green check.',
  },
  {
    date: '2026-12-15',
    kind: 'feature',
    title: 'A hands-on guide to Time Block',
    text: 'Follow a library-first plan from the calendar to a live run. Interactive examples cover pinned days, empty blocks, saved defaults, library categories, iPhone alarms, and the Lock Screen Live Activity.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'Pin a plan to a day',
    text: 'Tap the small day beside a plan’s start or end time to pin it to a specific date. Without a pin, the chip shows the next day Time Block will use. Starting a run pins its day automatically; unpinning returns the plan to its floating schedule.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'Overnight runs now keep their original day when stopped and restarted after midnight, so Google Calendar updates don’t create duplicates.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The Intended End time now appears during runs, so you can adjust it.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The running plan’s highlight is softer in dark mode.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'Change appearance from the app menu',
    text: 'Choose System, Light, or Dark directly under Settings in the app menu. The choice applies immediately on that device; the full setting remains in Settings › Interface.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'More room in the calendar',
    text: 'The calendar now fills its space without the rounded card frame. On desktop, late-night hours can scroll clear of the run bar, and the sidebar divider is subtler in dark mode.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'Open the full run from the run bar',
    text: 'Tap the run bar to open a larger live view with every block, progress, done toggles, and quick actions. Tap a block to edit it, or use the X beside the time range to return to the compact bar.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The Library block picker now stays clear of the iPhone notch, home indicator, keyboard, and run bar.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The current block is easier to spot in a running plan, with a readable title in the block’s color and the only progress strip. Checked-off blocks recede so the list is easier to scan.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'On phones, the run bar now reaches edge to edge without rounded corners.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'Run progress now matches the iPhone Live Activity more closely, with alarm markers and clearer upcoming blocks.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'On phones, the calendar sheet’s shadow no longer spills onto the top bar.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'On phones, tapping the plan list beside the open calendar sheet now closes it.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'Bigger Home Screen widgets',
    text: 'Add Time Block as a large or extra-large widget to see a bigger countdown and more upcoming blocks. Extra-large is available on iPad.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The “App updated” message now disappears when its progress bar finishes.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The calendar’s red current-time line is back and stays at the current time at every zoom level. Time labels now keep a steady size while zooming.',
  },
  {
    date: '2026-12-11',
    kind: 'feature',
    title: 'Your run stays on the Lock Screen',
    text: 'Keep your run visible on the Lock Screen, even during long or overnight plans. The card updates more reliably and shows when it is syncing or out of date.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Before deleting a custom alarm sound, you can see whether it’s the default and how many alarms use it. If it is the default, Time Block switches to the standard alarm sound.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'The block editor now closes the current dialog with Escape, keeps edits when closed, and clears custom alarm times correctly.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Alarm markers along the calendar now update when you switch days.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Your theme and text size now appear correctly as soon as the app opens.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Deleting an archived plan now removes it across your devices.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'The device that starts a run now manages its alarms. Switching plans mid-run keeps alarms active.',
  },
  {
    date: '2026-12-11',
    kind: 'feature',
    title: 'Know when to update your calendar',
    text: 'After you edit a block in a plan that’s on your calendar, the Update calendar button highlights until you sync the change.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Return straight to your running plan',
    text: 'Open Time Block during a run to go straight to the run view. Switching to another plan asks for confirmation first.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Edit blocks as you go',
    text: 'Block edits now apply as you make them, with Undo available when you close the editor. You can add, rename, delete, and adjust durations without leaving it.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Choose how times appear',
    text: 'Pick 12-hour, 24-hour, or compact time in Settings › Interface. The format applies across the app and syncs across your devices.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Scan alarm times at a glance',
    text: 'Blocks with several alarms now show a short summary you can tap to expand. Alarm lists also show a date just once when several times fall on the same day.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'What’s new',
    text: 'Open What’s new from the app menu or the App updated toast. A blue dot marks new changes and clears across your devices once you read them.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Light or dark mode',
    text: 'Choose Light or Dark in Settings › Interface, or match your device’s appearance.',
  },
  {
    date: '2026-12-10',
    kind: 'fix',
    text: 'On iPhone, the alarms panel now extends to the bottom of the screen without overlapping the home indicator.',
  },
  {
    date: '2026-12-10',
    kind: 'fix',
    text: 'Icons and controls now stay visible and readable in dark mode.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Custom alarm sounds',
    text: 'Add your own alarm sounds in Settings › Running Plans. Rename, reorder, or trim long clips with a fade-out. Alarms play on iPhone.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Per-block colors',
    text: 'Choose a color for any block from the editor’s swatches. Blocks without their own color use the plan’s color.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Plans are easier to scan',
    text: 'See each block’s start time, spot the current block while a plan runs, and read calendar blocks more easily. Long plans now scroll inside the plan card.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'App-wide text size',
    text: 'Adjust text size across the app with five settings on a slider in Settings › Interface.',
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: 'New alarms now use your chosen default sound, and the alarms panel stays at the bottom while a plan runs.',
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: 'The Lock Screen progress bar no longer jumps as its layout changes.',
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: 'A block’s color dot no longer overlaps its start time.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    title: 'Alarm collision warnings',
    text: 'If two alarms would ring at once, the editor tells you which one will ring and marks the conflict on the block.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    title: 'Preview or mute run alarms',
    text: 'See upcoming alarm times when a plan starts, or turn off all alarms for that run with one switch.',
  },
  {
    date: '2026-12-08',
    kind: 'feature',
    title: 'A smoother editor and calendar',
    text: 'The block editor’s menus and action buttons now have a consistent layout. Turning on a plan adjusts the calendar to fit it on screen.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    title: 'Alarms on blocks',
    text: 'Add alarms to any block to hear reminders while a plan runs on iPhone. Name each alarm, choose a sound or vibration, and see alarm times along the calendar’s edge.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    title: 'Block locations',
    text: 'Add a location to a block and it carries over to its Google Calendar event when you add the plan.',
  },
  {
    date: '2026-12-07',
    kind: 'feature',
    title: 'Spot the plan you’re running',
    text: 'The running plan is highlighted in its color, making it easier to spot.',
  },
  {
    date: '2026-12-07',
    kind: 'fix',
    text: 'If your Google session expires, signing in again now restores your connection.',
  },
  {
    date: '2026-12-05',
    kind: 'feature',
    title: 'Time Block for iPhone',
    text: 'Time Block is now available on iPhone and syncs with your Google account.',
  },
  {
    date: '2026-12-05',
    kind: 'feature',
    title: 'Live Activity and a widget',
    text: 'Follow your plan from the Lock Screen, Dynamic Island, or Home Screen, with the current block, a countdown, and what’s next.',
  },
  {
    date: '2026-12-05',
    kind: 'fix',
    text: 'Saving a new block to your library now keeps it in the list, and menus no longer tap through to blocks behind them.',
  },
  {
    date: '2026-12-04',
    kind: 'feature',
    title: 'timeblock.day',
    text: 'Visit Time Block at timeblock.day. Google sign-in now requests only the calendar access the app needs.',
  },
  {
    date: '2026-11-27',
    kind: 'feature',
    title: 'A welcome page for new visitors',
    text: 'Visitors who aren’t signed in now see an introduction to Time Block, with links to the privacy policy and terms in the app menu.',
  },
]

/**
 * Weeks with this many entries or more are split into one section per
 * day; quieter weeks get a single "Week of …" section.
 */
export const CHANGELOG_DAY_SPLIT_THRESHOLD = 8

export type ChangelogSection = {
  /** "Week of Dec 7", or a day like "Wed, Dec 9" in busy weeks. */
  heading: string
  features: ChangelogEntry[]
  fixes: ChangelogEntry[]
}

function parseLocalDate(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

/** Monday-start weeks. */
function startOfWeek(d: Date): Date {
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7))
  return day
}

function dateLabel(d: Date, now: Date, withWeekday: boolean): string {
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    ...(withWeekday ? { weekday: 'short' } : {}),
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  }
  return new Intl.DateTimeFormat(undefined, options).format(d)
}

function toSection(
  heading: string,
  items: ChangelogEntry[],
): ChangelogSection {
  return {
    heading,
    features: items.filter((item) => item.kind === 'feature'),
    fixes: items.filter((item) => item.kind === 'fix'),
  }
}

/** Group entries newest-first into week (or busy-week → day) sections. */
export function groupChangelogEntries(
  entries: ChangelogEntry[],
  now: Date = new Date(),
): ChangelogSection[] {
  const parsed = entries
    .map((entry) => ({ entry, date: parseLocalDate(entry.date) }))
    .filter(
      (item): item is { entry: ChangelogEntry; date: Date } =>
        item.date !== null,
    )
    .sort((a, b) => b.date.getTime() - a.date.getTime())

  const weeks = new Map<
    number,
    { monday: Date; items: { entry: ChangelogEntry; date: Date }[] }
  >()
  for (const item of parsed) {
    const monday = startOfWeek(item.date)
    const key = monday.getTime()
    let week = weeks.get(key)
    if (!week) {
      week = { monday, items: [] }
      weeks.set(key, week)
    }
    week.items.push(item)
  }

  const sections: ChangelogSection[] = []
  const orderedWeeks = [...weeks.values()].sort(
    (a, b) => b.monday.getTime() - a.monday.getTime(),
  )
  for (const week of orderedWeeks) {
    if (week.items.length < CHANGELOG_DAY_SPLIT_THRESHOLD) {
      sections.push(
        toSection(
          `Week of ${dateLabel(week.monday, now, false)}`,
          week.items.map((item) => item.entry),
        ),
      )
      continue
    }

    const days = new Map<number, { date: Date; items: ChangelogEntry[] }>()
    for (const item of week.items) {
      const day = new Date(
        item.date.getFullYear(),
        item.date.getMonth(),
        item.date.getDate(),
      )
      const key = day.getTime()
      let bucket = days.get(key)
      if (!bucket) {
        bucket = { date: day, items: [] }
        days.set(key, bucket)
      }
      bucket.items.push(item.entry)
    }
    const orderedDays = [...days.values()].sort(
      (a, b) => b.date.getTime() - a.date.getTime(),
    )
    for (const day of orderedDays) {
      sections.push(
        toSection(dateLabel(day.date, now, true), day.items),
      )
    }
  }
  return sections
}

/* --- What's-new modal open state --------------------------------------
 * The app menu (which lives inside TaskSidebar) and the "App updated"
 * toast both need to open the same modal, so it owns a tiny module-level
 * flag instead of threaded props. Subscribed via useSyncExternalStore.
 */
const changelogListeners = new Set<() => void>()
let changelogOpen = false

export function openChangelog() {
  if (changelogOpen) return
  changelogOpen = true
  for (const listener of changelogListeners) listener()
}

export function closeChangelog() {
  if (!changelogOpen) return
  changelogOpen = false
  for (const listener of changelogListeners) listener()
}

export function subscribeChangelog(listener: () => void): () => void {
  changelogListeners.add(listener)
  return () => {
    changelogListeners.delete(listener)
  }
}

export function isChangelogOpen(): boolean {
  return changelogOpen
}

/* --- Unread marker ------------------------------------------------------
 * The app menu shows an unread dot on "What's new" when the entries have
 * changed since the user last opened the modal. "Seen" is a fingerprint
 * of the entries stored on the synced user doc (clears on every device).
 * The fingerprint covers entry identity (date|kind|title), not text:
 * editing copy shouldn't re-dot every device for content they already saw.
 */
export function changelogFingerprint(): string {
  return CHANGELOG_ENTRIES.map(
    (e) => `${e.date}|${e.kind}|${e.title ?? ''}`,
  ).join('\n')
}

export function isChangelogUnread(seen: string | undefined | null): boolean {
  return seen !== changelogFingerprint()
}
