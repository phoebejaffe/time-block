export function DemoResetButton({ onReset }: { onReset: () => void }) {
  return (
    <button
      type="button"
      className="help-demo-reset"
      title="Reset this demo"
      aria-label="Reset this demo"
      onClick={onReset}
    >
      ↺
    </button>
  )
}

export function DemoHint({ children }: { children: React.ReactNode }) {
  return <p className="help-demo-hint">{children}</p>
}
