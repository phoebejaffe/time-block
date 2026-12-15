import { useState, type ReactNode } from 'react'
import { HelpPlanContext } from './helpPlanContext'
import { initialGroup } from './helpPlanData'

export function HelpPlanDemoProvider({ children }: { children: ReactNode }) {
  const [group, setGroup] = useState(() => initialGroup('build'))
  return (
    <HelpPlanContext.Provider
      value={{
        group,
        setGroup,
        reset: () => setGroup(initialGroup('build')),
      }}
    >
      {children}
    </HelpPlanContext.Provider>
  )
}
