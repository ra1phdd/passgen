// Re-export session state management
export {
  clearPersistedUnlock,
  clearSensitiveSessionState,
  isSessionClearEvent,
  filterAndSortItems,
  loadPersistedUnlock,
  notifySessionCleared,
  savePersistedUnlock,
  touchPersistedUnlock,
} from '../../session-state'
