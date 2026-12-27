import { taskTitleLabel } from '../lib/taskTitle'

export function TaskTitle({ title }: { title: string }) {
  if (title.trim() === '') return <em>{taskTitleLabel(title)}</em>
  return <>{title}</>
}
