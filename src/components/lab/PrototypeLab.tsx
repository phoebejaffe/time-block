import { useEffect, useState, type ReactNode } from 'react'
import { usePlan } from '../../hooks/usePlan'
import { applyThemePreference, getThemePreference } from '../../lib/theme'
import { SpatialLab } from './layout/SpatialLab'
import { TheaterLab } from './layout/TheaterLab'
import { LayersLab } from './layout/LayersLab'
import { ShellA } from './redesign2/ShellA'
import { ShellB } from './redesign2/ShellB'
import { ShellC } from './redesign2/ShellC'
import { ShellD } from './redesign2/ShellD'
import {
  createBlockGroup,
  createTask,
  formatDurationMinutes,
  type BlockGroup,
  type Task,
} from '../../lib/tasks'
import { BlockGroupPanel } from '../TaskSidebar'
import { BlockTextEntry } from './BlockTextEntry'
import { QuickAddLine } from './QuickAddLine'
import { BlockGridEditor } from './BlockGridEditor'
import { EditPlanAsText } from './EditPlanAsText'

const noop = () => {}
const DEFAULT_MINUTES = 30

function seedGroup(): BlockGroup {
  const start = new Date()
  start.setHours(9, 0, 0, 0)
  return createBlockGroup({
    name: 'Lab plan',
    anchor: { kind: 'start', at: start.toISOString() },
    tasks: [
      createTask({ title: 'Shower', durationMinutes: 20 }),
      createTask({ title: 'Coffee + email', durationMinutes: 25 }),
      createTask({ title: 'Deep work', durationMinutes: 90 }),
    ],
  })
}

function LabEcho({ tasks }: { tasks: Task[] }) {
  if (tasks.length === 0) {
    return <p className="muted lab-echo-empty">No blocks yet.</p>
  }
  const shown = tasks.slice(0, 12)
  return (
    <ul className="lab-echo">
      {shown.map((task) => (
        <li key={task.id} className="lab-echo-row">
          <span className={task.disabled ? 'is-disabled' : undefined}>
            {task.title}
          </span>
          <span className="muted">
            {formatDurationMinutes(task.durationMinutes)}
            {task.empty ? ' · empty' : ''}
          </span>
        </li>
      ))}
      {tasks.length > shown.length && (
        <li className="muted">… {tasks.length - shown.length} more</li>
      )}
    </ul>
  )
}

function LabSection({
  tag,
  title,
  hint,
  children,
}: {
  tag: string
  title: string
  hint: string
  children: ReactNode
}) {
  return (
    <section className="lab-section">
      <div className="lab-section-head">
        <span className="lab-tag">{tag}</span>
        <h2>{title}</h2>
      </div>
      <p className="lab-hint muted">{hint}</p>
      {children}
    </section>
  )
}

function BlockEntryLab() {
  const plan = usePlan()
  const group = plan.plan.groups[0]
  const [editingId, setEditingId] = useState<string | null>(null)
  const [pasteSeed, setPasteSeed] = useState<{
    text: string
    index: number | null
  } | null>(null)
  const [textModalOpen, setTextModalOpen] = useState(false)

  const { replacePlan } = plan
  useEffect(() => {
    replacePlan({ groups: [seedGroup()] })
  }, [replacePlan])

  if (!group) return null

  const append = (tasks: Omit<Task, 'id'>[]) => plan.addTasks(group.id, tasks)

  return (
    <>
      <p className="muted lab-hint">
        Every mock writes into one real in-memory plan (nothing syncs). Grammar
        everywhere: <code>30 Title</code>, <code>Title — 30m</code>,{' '}
        <code>Title (30m)</code>, <code>1h30</code>, <code>1:30</code>, bare
        title → 30m default, <code>~</code> line → empty spacer,{' '}
        <code>! </code> → disabled, bullets/numbering stripped.
      </p>

      <LabSection
        tag="A2"
        title="Quick-add line"
        hint="A persistent single input: type `25 Pack lunch`, Enter, the block lands in the list, input stays for the next. Paste a multi-line list into it and it routes to the text card."
      >
        <QuickAddLine
          defaultDurationMinutes={DEFAULT_MINUTES}
          onAdd={append}
          onPasteMultiline={(text) =>
            setPasteSeed({ text, index: null })
          }
        />
        <LabEcho tasks={group.tasks} />
      </LabSection>

      <LabSection
        tag="D2"
        title="Text entry as modal"
        hint="Same card, ···-menu-style: a button opens it as a modal (backdrop/Escape/×). Same parser, different chrome — which feels right?"
      >
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setTextModalOpen(true)}
        >
          Add blocks from text…
        </button>
        <LabEcho tasks={group.tasks} />
      </LabSection>

      <LabSection
        tag="A1 + D3"
        title="Real plan panel — chained add + paste-intercept"
        hint="This is the real sidebar component. A1: Custom inserts a block immediately and edits apply live (a blank title is discarded by the app shell on close — the lab keeps it). D3: paste multi-line text into a blank block's title field — it opens the text-entry card with your paste."
      >
        <BlockGroupPanel
          group={group}
          collapsedLabel="Lab plan"
          canDeleteGroup={false}
          canMoveGroupUp={false}
          canMoveGroupDown={false}
          busy={false}
          mode="planning"
          pushedEvents={[]}
          pushSnapshots={[]}
          editingId={editingId}
          onEditingIdChange={setEditingId}
          onInsertTask={(task, index) =>
            plan.insertTaskAt(group.id, task, index)
          }
          onUpdate={(task) => plan.updateTask(group.id, task)}
          onRemove={(id) => plan.removeTask(group.id, id)}
          onReorder={(from, to) => plan.reorderTasks(group.id, from, to)}
          onAnchorChange={(anchor) => plan.setAnchor(group.id, anchor)}
          onDeleteGroup={noop}
          onDuplicateGroup={noop}
          onArchiveGroup={noop}
          onMoveGroupUp={noop}
          onMoveGroupDown={noop}
          onSaveCheckpoint={() => plan.saveCheckpoint(group.id)}
          onRevertToCheckpoint={() => plan.revertToCheckpoint(group.id)}
          onGotDelayed={noop}
          onSetGroupEnabled={(enabled) =>
            plan.setGroupEnabled(group.id, enabled)
          }
          onOpenCommit={noop}
          onDeleteFromCalendar={noop}
          onTaskEditPreview={noop}
          onOpenName={noop}
          onSetGroupColor={(color) => plan.setGroupColor(group.id, color)}
          blockLibrary={{ updatedAt: '', categories: [] }}
          onAddFromLibrary={(inputs, index) =>
            plan.insertTasksAt(
              group.id,
              inputs,
              index ?? group.tasks.length,
            )
          }
          onAddToLibrary={noop}
          timeStepMinutes={5}
          defaultBlockMinutes={DEFAULT_MINUTES}
          onCustomAddPasteMultiline={(text, insertIndex) => {
            setEditingId(null)
            const placeholder =
              insertIndex != null ? group.tasks[insertIndex] : undefined
            if (placeholder && !placeholder.title.trim()) {
              plan.removeTask(group.id, placeholder.id)
            }
            setPasteSeed({ text, index: insertIndex })
          }}
        />
        {pasteSeed && (
          <div className="lab-paste-card">
            <p className="lab-hint muted">
              D3 intercept — multi-line paste in the title field opened this:
            </p>
            <BlockTextEntry
              initialText={pasteSeed.text}
              defaultDurationMinutes={DEFAULT_MINUTES}
              onSubmit={(tasks) => {
                plan.insertTasksAt(
                  group.id,
                  tasks,
                  pasteSeed.index ?? group.tasks.length,
                )
                setPasteSeed(null)
              }}
              onCancel={() => setPasteSeed(null)}
            />
          </div>
        )}
      </LabSection>

      <LabSection
        tag="A3"
        title="Spreadsheet grid"
        hint="Title + minutes cells, Tab flows across, Enter jumps to the next row, a blank row always trails. Paste a two-column selection from Sheets/Notes (either column order)."
      >
        <BlockGridEditor
          defaultDurationMinutes={DEFAULT_MINUTES}
          onAdd={append}
        />
        <LabEcho tasks={group.tasks} />
      </LabSection>

      <LabSection
        tag="B / D1"
        title="Multi-line text card"
        hint="The bulk surface as an inline card: paste or type one block per line, preview updates live, Add N blocks commits them."
      >
        <BlockTextEntry
          defaultDurationMinutes={DEFAULT_MINUTES}
          autoFocus={false}
          onSubmit={append}
        />
        <LabEcho tasks={group.tasks} />
      </LabSection>

      <LabSection
        tag="D4"
        title="Edit the whole list as text"
        hint="The current list serialized to text — edit freely, Apply replaces the list. Bulk edit, not just bulk add."
      >
        <EditPlanAsText
          key={group.tasks.map((t) => t.id).join(':')}
          tasks={group.tasks}
          defaultDurationMinutes={DEFAULT_MINUTES}
          onApply={(tasks) =>
            plan.replaceTasks(
              group.id,
              tasks.map((t) => createTask(t)),
            )
          }
        />
      </LabSection>

      {textModalOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setTextModalOpen(false)
          }}
        >
          <div
            className="modal-dialog modal-dialog-wide"
            role="dialog"
            aria-modal="true"
            aria-labelledby="lab-text-modal-title"
          >
            <div className="modal-header">
              <h2 id="lab-text-modal-title">Add blocks from text</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close"
                onClick={() => setTextModalOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <BlockTextEntry
                defaultDurationMinutes={DEFAULT_MINUTES}
                onSubmit={(tasks) => {
                  append(tasks)
                  setTextModalOpen(false)
                }}
                onCancel={() => setTextModalOpen(false)}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const LAB_GROUPS = [
  {
    id: 'r1',
    label: 'UI redesign 1',
    tabs: [
      { id: 'spatial', label: 'Spatial' },
      { id: 'theater', label: 'Theater' },
      { id: 'layers', label: 'Layers' },
    ],
  },
  {
    id: 'r2',
    label: 'UI redesign 2',
    tabs: [
      { id: 'r2a', label: 'A' },
      { id: 'r2b', label: 'B' },
      { id: 'r2c', label: 'C' },
      { id: 'r2d', label: 'D' },
    ],
  },
  { id: 'blocks', label: 'Block entry', tabs: [] as const },
] as const

type LabLeafId =
  | 'spatial'
  | 'theater'
  | 'layers'
  | 'r2a'
  | 'r2b'
  | 'r2c'
  | 'r2d'
  | 'blocks'

const LAB_LEAVES: { id: LabLeafId; label: string }[] = LAB_GROUPS.flatMap(
  (g): { id: LabLeafId; label: string }[] =>
    g.tabs.length
      ? g.tabs.map((t) => ({ id: t.id as LabLeafId, label: t.label }))
      : [{ id: g.id as LabLeafId, label: g.label }],
)

function groupOf(leaf: LabLeafId): (typeof LAB_GROUPS)[number] {
  return LAB_GROUPS.find(
    (g) =>
      g.id === leaf || g.tabs.some((t) => t.id === leaf),
  )!
}

function initialLabTab(): LabLeafId {
  const param = new URLSearchParams(window.location.search).get('lab')
  return LAB_LEAVES.some((t) => t.id === param)
    ? (param as LabLeafId)
    : 'spatial'
}

export function PrototypeLab() {
  const [tab, setTab] = useState<LabLeafId>(initialLabTab)
  const [labTheme, setLabTheme] = useState<'light' | 'dark'>('light')

  useEffect(() => {
    document.documentElement.dataset.theme = labTheme
    return () => applyThemePreference(getThemePreference())
  }, [labTheme])

  const selectTab = (id: LabLeafId) => {
    setTab(id)
    const url = new URL(window.location.href)
    url.searchParams.set('lab', id)
    window.history.replaceState(null, '', url)
  }

  const group = groupOf(tab)

  return (
    <div
      className={tab === 'blocks' ? 'lab-page' : 'lab-page lab-page--wide'}
    >
      <header className="lab-header">
        <h1>Prototype lab</h1>
        <nav className="lab-tabs" aria-label="Prototype sections">
          {LAB_GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              className={
                g.id === group.id ? 'lab-tab is-active' : 'lab-tab'
              }
              onClick={() =>
                selectTab(
                  (g.tabs.length ? g.tabs[0]!.id : g.id) as LabLeafId,
                )
              }
            >
              {g.label}
            </button>
          ))}
          <button
            type="button"
            className="lab-tab lab-theme-toggle"
            onClick={() =>
              setLabTheme((t) => (t === 'light' ? 'dark' : 'light'))
            }
          >
            {labTheme === 'light' ? '☀︎ Light' : '◑ Dark'}
          </button>
        </nav>
        {group.tabs.length > 1 && (
          <nav
            className="lab-tabs lab-tabs-sub"
            aria-label={`${group.label} variants`}
          >
            {group.tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                className={
                  t.id === tab ? 'lab-tab is-active' : 'lab-tab'
                }
                onClick={() => selectTab(t.id as LabLeafId)}
              >
                {t.label}
              </button>
            ))}
          </nav>
        )}
      </header>

      {tab === 'spatial' && <SpatialLab />}
      {tab === 'theater' && <TheaterLab />}
      {tab === 'layers' && <LayersLab />}
      {tab === 'r2a' && <ShellA />}
      {tab === 'r2b' && <ShellB />}
      {tab === 'r2c' && <ShellC />}
      {tab === 'r2d' && <ShellD />}
      {tab === 'blocks' && <BlockEntryLab />}
    </div>
  )
}
