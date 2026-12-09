import { useCallback, useEffect, useState } from 'react'
import { type Project, type SyncState, newProject, newSyncState } from '../core/model/types'

/**
 * Everything lives in this browser's localStorage. Nothing is uploaded.
 * The master password is deliberately NOT part of this state.
 */
export interface AppState {
  project: Project
  sync: SyncState
}

const STORAGE_KEY = 'ae100-programmer.v1'

export const freshState = (): AppState => ({ project: newProject(), sync: newSyncState() })

export function parseState(json: string): AppState {
  const data = JSON.parse(json) as Partial<AppState>
  if (data.project?.schemaVersion !== 1 || !Array.isArray(data.project.residents) || !Array.isArray(data.project.codes) || !data.sync?.snapshot) {
    throw new Error('This file is not an AE-100 Programmer backup')
  }
  const fresh = freshState()
  return {
    project: { ...fresh.project, ...data.project, settings: { ...fresh.project.settings, ...data.project.settings } },
    sync: { ...fresh.sync, ...data.sync },
  }
}

function load(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return parseState(raw)
  } catch {
    // Corrupt or foreign data: start clean rather than crash.
  }
  return freshState()
}

export function useAppState() {
  const [state, setState] = useState<AppState>(load)
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  }, [state])
  const setProject = useCallback((update: (p: Project) => Project) => setState((s) => ({ ...s, project: update(s.project) })), [])
  const setSync = useCallback((update: (s: SyncState) => SyncState) => setState((s) => ({ ...s, sync: update(s.sync) })), [])
  return { state, setState, setProject, setSync }
}

export function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export const fileStamp = (): string => new Date().toISOString().slice(0, 10)
