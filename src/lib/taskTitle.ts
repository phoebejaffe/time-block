export function taskTitleLabel(title: string): string {
  return title.trim() === '' ? 'untitled' : title
}
