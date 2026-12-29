/**
 * The user-facing changelog behind "What's new".
 *
 * Writing entries: `feature` is a user-facing change — a short bold
 * `title` plus a line or two of `text`. `fix` is a single untitled line
 * under a small "Fixed" heading. Follow the user-facing copy rules in
 * `AGENTS.md`: lead with the benefit, use plain visible terms, and keep the
 * tone direct and reassuring. When several commits
 * land on the same feature or fix, fold them into one entry instead of
 * listing every iteration — including bundling a handful of small
 * usability tweaks into one "polish" feature.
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
    date: '2026-12-29',
    kind: 'fix',
    text: 'Running-plan Live Activities now clean up stale duplicates more reliably and retry startup failures gradually instead of in a rapid loop.',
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
    title: 'Save blocks exactly where they belong',
    text: 'Add a plan block to your block library at the exact spot you choose: open the block menu, expand a folder, and click the blue line to place it in the list. Block library is also one tap away at the bottom of the plan list.',
  },
  {
    date: '2026-12-28',
    kind: 'feature',
    title: 'Finished runs tidy themselves up',
    text: 'When a running plan ends automatically, its plan card now collapses in the plan list so finished runs stay out of your way.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Countdown timers now read 4:32 instead of 04:32 when less than 10 minutes remain.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Toast messages now include a small × so you can dismiss them immediately instead of waiting for them to clear.',
  },
  {
    date: '2026-12-28',
    kind: 'fix',
    text: 'Google sign-in now asks for the calendar access Time Block uses to show events and add or update pushed blocks in one permission screen.',
  },
  {
    date: '2026-12-28',
    kind: 'feature',
    title: 'Neutral dark mode',
    text: 'Dark mode now uses neutral gray surfaces instead of brown-tinted ones, with a cooler background and matching cards, menus, borders, and calendar grid.',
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
    text: 'While a plan runs, the current block stays centered as blocks change and when you return to Time Block or close the run details. If you scroll or edit blocks, Time Block stays out of your way for 10 seconds, but returning after leaving starts fresh.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'On desktop, running plans now resize and scroll into view above the bottom run bar instead of disappearing underneath it, and the compact run bar uses a subtler shadow.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'The rename-plan check button is now easy to read, and the pencil sits closer to the plan name.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'Custom colors now preview as you move through the color picker. Done keeps the color; Cancel or closing the picker restores the previous one.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'Automatic calendar sync now updates only the calendar events that changed, waits a little longer while you edit, and can finish an in-progress update after you leave the iPhone app. If a sync is interrupted, it catches up after reopening.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'More run context on phones',
    text: 'The expanded run view on phones now shows two previous blocks and four upcoming blocks, matching desktop. Rows fade more as they get farther from the current block.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Clearer run start and finish states',
    text: 'Before the first block begins, the expanded run view now says "Plan starting in" with the time remaining, while keeping the first block visible below. Finished runs use consistent completion wording on desktop and mobile.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Desktop runs match the phone',
    text: 'Opening a running plan on desktop now uses the phone sheet\'s layout, scaled up for the larger screen: a big countdown ring, more blocks before and after the current one, progress bar, and large run controls. Current and neighboring block text grows with wider desktop windows. The plan list no longer repeats inside the sheet.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Enter custom blocks back-to-back',
    text: 'While creating a custom block, press ⌘Return (Ctrl+Return on Windows or Linux) to save it and open the next blank block right after it.',
  },
  {
    date: '2026-12-27',
    kind: 'feature',
    title: 'Rename plans in place',
    text: 'Tap the pencil beside a plan name to edit it right where it appears. Press Return or tap the check button to save — no separate dialog.',
  },
  {
    date: '2026-12-27',
    kind: 'fix',
    text: 'Blocks without a title now appear as italic "untitled" instead of leaving a blank space.',
  },
  {
    date: '2026-12-26',
    kind: 'feature',
    title: 'Archived plans in the menu',
    text: 'Open Menu › Archived plans to search, organize, and duplicate archived plans without scrolling to the bottom of the plan list. On the web, Reload app now sits just above Sign out; it no longer appears in the iPhone app.',
  },
  {
    date: '2026-12-25',
    kind: 'feature',
    title: 'Swipe plans to archive',
    text: 'On touch screens, swipe left on a collapsed plan to reveal Archive. Tap it, or keep swiping to archive the plan right away; Undo can bring it back. The same swipe deletes a plan inside Archived plans.',
  },
  {
    date: '2026-12-22',
    kind: 'feature',
    title: 'Running plans stay in view',
    text: 'Opening Time Block during a run now scrolls the plan list to the running plan, so its controls are ready when you return.',
  },
  {
    date: '2026-12-21',
    kind: 'feature',
    title: 'Easier run controls',
    text: 'Tap the top of the expanded run view to collapse it. The iPhone that manages a run can now mute one alarm or all alarms without leaving that view. On phones, the compact run bar uses one gray surface from top to bottom.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'Automatic calendar sync now retries up to three times when a network connection drops, and tries again when you return to the app or reconnect instead of leaving a warning right away.',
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
    text: 'Menu › Report a problem now reports bugs right inside the app: describe what happened, attach screenshots or a screen recording, and send. Everything you send is private and deletes automatically after seven days. Time Block can include a diagnostics snapshot to help reproduce the problem — you can turn it off before sending.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'If reopening the app briefly loses track of a running plan, iPhone alarms can re-arm when the run reappears, and run-specific alarm mutes are preserved.',
  },
  {
    date: '2026-12-21',
    kind: 'fix',
    text: 'Reopening Time Block during a run now keeps the plan running, and the Live Activity starts more reliably when a plan has several alarms.',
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
    text: 'When a plan continues past midnight, the calendar gutter now uses stronger orange or blue shading and repeats the adjacent weekday sideways in muted type, shortening it when space is tight. The old direction arrows are gone.',
  },
  {
    date: '2026-12-19',
    kind: 'fix',
    text: 'Typing a plan time in a browser is now easier: clicking the time selects the whole value, so typing a replacement like 12:15 updates it directly.',
  },
  {
    date: '2026-12-19',
    kind: 'feature',
    title: 'Clearer alarm warnings',
    text: 'The block editor now warns when an alarm would fire after its plan ends. Collapsed alarm summaries stay green when everything looks right, and turn orange with a warning triangle when an alarm needs attention. The Add alarm button also drops its bell once a block has an alarm.',
  },
  {
    date: '2026-12-19',
    kind: 'feature',
    title: 'A ready-made block library',
    text: 'A new library now starts with Morning, Work, and Evening categories filled with reusable everyday blocks in a typical order. Edit, reorder, or delete any of them to make it yours.',
  },
  {
    date: '2026-12-19',
    kind: 'fix',
    text: 'Automatic calendar sync no longer stays paused after dragging or reordering blocks.',
  },
  {
    date: '2026-12-19',
    kind: 'fix',
    text: 'Duration changes in the block editor now apply as you type or use the arrow keys, so automatic calendar sync can follow them after a one-second pause.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'Edits made on your other devices now reliably show up, even when a device clock is slightly off.',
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
    text: 'When adding or updating a plan on Google Calendar, turn on “Keep calendar up to date with this plan” and later block edits update the same calendar events automatically. Settings › Calendars can turn this on by default for newly added plans, and you can reopen the plan’s calendar button any time to retry a sync or turn it off.',
  },
  {
    date: '2026-12-18',
    kind: 'feature',
    title: 'A clearer first look at Time Block',
    text: 'The homepage now explains more clearly how Time Block helps you back plan, run the plan, and adjust when things take longer — with a live demo you can drag and edit.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'A calendar change is no longer reported as failed just because the in-app calendar view could not refresh afterward.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'If synced plan data cannot be read, Time Block keeps the current plan instead of replacing it with a default.',
  },
  {
    date: '2026-12-18',
    kind: 'fix',
    text: 'Calendar updates can recover Time Block events when local sync history is missing and remove duplicates left by overlapping updates.',
  },
  {
    date: '2026-12-18',
    kind: 'feature',
    title: 'Pin a plan to a past day',
    text: 'You can now pin a plan to a day that already passed — useful for updating an earlier plan on Google Calendar. The day picker warns before pinning a past day, and the plan stays pinned until you unpin it.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'A calendar push that finishes just before the app closes or the connection drops no longer loses track of the events it wrote, so a later update won’t add duplicates or bring back removed events.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'A calendar push or delete finishing on one device no longer loses tracking for events saved from another device, so later updates can reuse them instead of adding duplicates.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The calendar now shows an unpinned plan only on the day shown beside it in the plan list, instead of repeating it on other days you browse.',
  },
  {
    date: '2026-12-17',
    kind: 'feature',
    title: 'Delete your account from Settings',
    text: 'You can permanently delete your Time Block account and synced data from Settings after confirming and verifying your Google sign-in. If cleanup is interrupted, sync stays paused while you retry. Google Calendar events remain in your Google account.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The mobile run strip now has a gray progress band, a soft white shadow, and a clear orange live light.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Running schedule controls now align more cleanly; the Goal shows only a small day offset when it falls on another day, and the pinned-day icon is quieter.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Late running-plan status now uses clear red text without a surrounding panel.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Plan timing controls now use consistent underlined text, compact rounded actions, and clearer spacing.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Block rows use one pixel less padding above and below, leaving a little more room in the plan list.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Running plan timing controls use tighter spacing, three-letter day labels, and a right-aligned Goal. “I’m delayed” is more compact, on-time status omits the finish time, and block rows no longer cover status in short plans.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Long plans now use more of the available pane height before their block lists scroll.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The collapsed run bar no longer shows “0 alarms set” after a run’s last alarm has passed.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'Live Activities from runs that already ended no longer get stuck in Notification Center with out-of-date text — Time Block now cleans up leftover activities itself, and long runs hand off to a fresh activity on schedule instead of minutes after starting.',
  },
  {
    date: '2026-12-17',
    kind: 'fix',
    text: 'The iPhone Live Activity now keeps its text readable when its background changes appearance, including on the Always-On display.',
  },
  {
    date: '2026-12-17',
    kind: 'feature',
    title: 'Plans and calendar share the phone screen',
    text: 'On phones, drag the divider farther to resize plans and calendar, or pull it to the bottom with a magnetic snap to hide the calendar; a floating Calendar button brings it back. Running plans show color-coded progress in a slim strip with a neutral light-gray surface and subtle shadow, plus a compact nearby-block view. The calendar date controls fit in a shorter bar, with borderless Previous/Next arrows. Tall plans use more of their lane and scroll their own blocks right up to the pane edges, and starting one centers it. The Add/Update calendar button sits beside Library block and Custom, and the “New to Time Block?” card no longer takes space in the plan list.',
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
    text: 'The iPhone widget now keeps unpinned plans rolling onto their next inferred day after the current one ends, even when Time Block stays closed.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Ending a run now keeps turning off its iPhone alarms and Live Activity even if the app closes or the network drops before sync finishes. If ownership can’t be verified, Time Block now says alarms aren’t armed instead of silently re-arming them.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Browsing the calendar no longer changes which day an unpinned plan adds, updates, or deletes on Google Calendar. Those actions now use the date shown beside the plan.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'The Text size slider in Settings now labels every stop with its percentage instead of showing the current value in the middle.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Regular calendar time labels no longer show next-day or previous-day arrows; those markers only appear on the extra overflow hours.',
  },
  {
    date: '2026-12-16',
    kind: 'feature',
    title: 'Overnight plans stay on both days',
    text: 'In Day view, an enabled overnight plan now continues through midnight. Scroll past the end or beginning of the day to follow it, and timed Google Calendar events appear inside the extra hours the plan opens. Previous-day overflow is tinted orange and next-day overflow blue.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Alarm ticks now appear on the Live Activity’s circular block progress, including alarms set for the exact end of a block.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Starting a run no longer shows a counted summary of alarms that will play normally; you only see a warning if alarms won’t run on this device.',
  },
  {
    date: '2026-12-16',
    kind: 'feature',
    title: 'Open a run from the Live Activity',
    text: 'Tap your Live Activity on the Lock Screen or Dynamic Island to open Time Block directly to the running plan’s full live view.',
  },
  {
    date: '2026-12-16',
    kind: 'fix',
    text: 'Custom colors no longer apply halfway through picking. Choose a color in the picker, then use Done in the swatch row; Cancel keeps the previous color.',
  },
  {
    date: '2026-12-15',
    kind: 'feature',
    title: 'A slimmer run bar',
    text: 'The compact run bar now shows only the next upcoming block, leaving more room for the calendar. I’m delayed sits beside the running plan’s Intended End controls as a quiet grey chip, and remains available in the full run view. On-time runs now show a green check in the end status.',
  },
  {
    date: '2026-12-15',
    kind: 'feature',
    title: 'A hands-on guide to Time Block',
    text: 'Follow a library-first plan from the calendar to a live run, with interactive examples for pinned days, empty blocks, saved defaults, and library categories. The guide also explains iPhone block alarms and previews the Lock Screen Live Activity.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'Pin a plan to a day',
    text: 'Tap the small day beside a plan’s start or end time to pin it to a specific date. When it isn’t pinned, the chip shows the day Time Block infers for the next occurrence. Starting a run pins its day automatically, and unpinning returns the plan to its usual floating schedule.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'Overnight runs now keep their original day when stopped and restarted after midnight, so updating Google Calendar does not create a duplicate set of events for the next day.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The Intended End time now appears during runs so it can be adjusted.',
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
    text: 'Choose System, Light, or Dark directly under Settings in the app menu. Your choice applies immediately on that device, and the full appearance setting remains in Settings › Interface.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'More room in the calendar',
    text: 'The calendar now fills its pane without the rounded card frame, keeping just a subtle bottom edge. On desktop, you can scroll late-night hours clear of the run bar, and the sidebar divider is subtler in dark mode.',
  },
  {
    date: '2026-12-14',
    kind: 'feature',
    title: 'Open the full run from the run bar',
    text: 'Tap the run bar to see a larger live view of your run with every block, progress, done toggles, and quick actions. Tap a block to edit it in your plan, or use the X beside the plan’s time range to return to the compact bar. Progress fills smoothly as time passes and jumps straight into place when you edit the plan.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The Library block picker now stays clear of the iPhone notch, home indicator, keyboard, and run bar.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'In a running plan, the current block is easier to spot with a readable color-matched title and the only progress strip, which fills smoothly with time and jumps into place when the plan changes. Checked-off blocks recede so the list is easier to scan.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'On phones, the run bar now sits flush edge-to-edge without rounded corners, with the plan progress strip placed for each shell: near the bottom inset in the iPhone app and with extra breathing room on mobile web.',
  },
  {
    date: '2026-12-14',
    kind: 'fix',
    text: 'The run progress bar now matches the iPhone Live Activity more closely: alarms appear as vertical lines across the bar, blocks sit closer together, and upcoming blocks keep clearer color.',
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
    text: 'The calendar’s red “right now” line is back and stays pinned to the current time at every zoom level, and the time labels on the left edge now keep a steady size while zooming.',
  },
  {
    date: '2026-12-11',
    kind: 'feature',
    title: 'Your run stays on the Lock Screen',
    text: 'Keep your run visible on the Lock Screen, even during long or overnight plans. The card now updates more reliably and shows when it’s syncing or when its information is out of date.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'Before you delete a custom alarm sound, you’ll see whether it’s the default and how many alarms use it. If it’s the default, Time Block switches to its standard alarm sound.',
  },
  {
    date: '2026-12-11',
    kind: 'fix',
    text: 'The block editor now closes the dialog you’re viewing when you press Escape, keeps your edits when you close it, and correctly clears a custom alarm time.',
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
    text: 'The device that starts a run now manages its alarms and auto-end. Switching plans mid-run also keeps alarms active.',
  },
  {
    date: '2026-12-11',
    kind: 'feature',
    title: 'Know when to update your calendar',
    text: 'After you edit a block in a plan that’s on your calendar, its Update calendar button highlights until you sync the changes.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Return straight to your running plan',
    text: 'Open Time Block during a run and it takes you straight to the run view. To switch to another plan, confirm the change first.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Edit blocks as you go',
    text: 'Changes in the block editor now apply as you make them, with an Undo option when you close after editing. Add, rename, or delete blocks in the editor, and replace durations more quickly.',
  },
  {
    date: '2026-12-10',
    kind: 'feature',
    title: 'Choose how times appear',
    text: 'Choose 12-hour, 24-hour, or compact time in Settings › Interface. Your choice applies to blocks, the calendar, and alarm lists, syncs across devices, and follows your device until you choose a format.',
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
    text: 'Personalize your alarms with your own sounds in Settings › Running Plans. Rename, reorder, or trim long clips with a fade-out; alarms play on iPhone.',
  },
  {
    date: '2026-12-09',
    kind: 'feature',
    title: 'Per-block colors',
    text: "Choose a color for any block from the editor's swatches. Blocks without their own color use the plan's color.",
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
    text: "The plan's lock-screen progress bar now stays steady as its layout changes.",
  },
  {
    date: '2026-12-09',
    kind: 'fix',
    text: "A block's color dot no longer overlaps its start time.",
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
    text: 'Check upcoming alarm times when a plan starts, or turn off all alarms for that run with one switch.',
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
    text: 'The plan you’re running is highlighted with its color, so it’s easier to spot.',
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
    text: 'Take your plans with you: Time Block is now available as an iPhone app and syncs with your Google account.',
  },
  {
    date: '2026-12-05',
    kind: 'feature',
    title: 'Live Activity and a widget',
    text: 'Follow your plan from the Lock Screen, Dynamic Island, or home screen, with the current block, a countdown, and what’s next.',
  },
  {
    date: '2026-12-05',
    kind: 'fix',
    text: 'Saving a new block to your library now keeps it in the list, and menus no longer trigger actions on blocks behind them.',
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
