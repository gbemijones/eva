import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { Channels, Events, Sends, type BackupInfo, type Line, type MemoryItem, type SpeechCommand, type Status, type SubmitResult, type CloudVoice, type VoiceList } from '../shared/ipc'

function subscribe<T>(channel: string, callback: (value: T) => void): () => void {
  const listener = (_event: IpcRendererEvent, value: T): void => callback(value)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// The only surface the renderer sees. Named channels, no generic send/invoke.
const api = {
  getStatus: (): Promise<Status> => ipcRenderer.invoke(Channels.getStatus),
  submitText: (text: string): Promise<SubmitResult> => ipcRenderer.invoke(Channels.submitText, text),
  toggleMute: (): Promise<void> => ipcRenderer.invoke(Channels.toggleMute),
  togglePanel: (): Promise<void> => ipcRenderer.invoke(Channels.togglePanel),
  startEnrollment: (): Promise<void> => ipcRenderer.invoke(Channels.startEnrollment),
  cancelEnrollment: (): Promise<void> => ipcRenderer.invoke(Channels.cancelEnrollment),
  quit: (): Promise<void> => ipcRenderer.invoke(Channels.quit),
  connectClaude: (): Promise<void> => ipcRenderer.invoke(Channels.connectClaude),
  connectGoogle: (): Promise<void> => ipcRenderer.invoke(Channels.connectGoogle),
  connectOpenAI: (): Promise<void> => ipcRenderer.invoke(Channels.connectOpenAI),
  connectElevenLabs: (): Promise<void> => ipcRenderer.invoke(Channels.connectElevenLabs),
  listVoices: (): Promise<VoiceList> => ipcRenderer.invoke(Channels.listVoices),
  sampleVoice: (id: string): Promise<boolean> => ipcRenderer.invoke(Channels.sampleVoice, id),
  chooseVoice: (voice: CloudVoice): Promise<string | null> => ipcRenderer.invoke(Channels.chooseVoice, voice),
  connectSpotify: (): Promise<void> => ipcRenderer.invoke(Channels.connectSpotify),
  listMemories: (query: string): Promise<MemoryItem[]> => ipcRenderer.invoke(Channels.listMemories, query),
  updateMemory: (id: number, content: string, category: string | null): Promise<MemoryItem | null> =>
    ipcRenderer.invoke(Channels.updateMemory, { id, content, category }),
  deleteMemory: (id: number): Promise<boolean> => ipcRenderer.invoke(Channels.deleteMemory, id),
  deleteAllMemories: (): Promise<number> => ipcRenderer.invoke(Channels.deleteAllMemories),
  memoryEnabled: (): Promise<boolean> => ipcRenderer.invoke(Channels.memoryEnabled),
  unlock: (): Promise<void> => ipcRenderer.invoke(Channels.unlock),
  revokeAll: (): Promise<void> => ipcRenderer.invoke(Channels.revokeAll),
  exportData: (): Promise<void> => ipcRenderer.invoke(Channels.exportData),
  loginItem: (): Promise<{ available: boolean; on: boolean }> => ipcRenderer.invoke(Channels.loginItem),
  setLoginItem: (on: boolean): Promise<{ available: boolean; on: boolean }> => ipcRenderer.invoke(Channels.setLoginItem, on),
  health: (): Promise<{ helper: { accessibility: boolean; screenRecording: boolean } | null; helperError?: string }> => ipcRenderer.invoke(Channels.health),
  setMemoryEnabled: (on: boolean): Promise<boolean> => ipcRenderer.invoke(Channels.setMemoryEnabled, on),
  backupInfo: (): Promise<BackupInfo | null> => ipcRenderer.invoke(Channels.backupInfo),
  backupChooseFolder: (): Promise<void> => ipcRenderer.invoke(Channels.backupChooseFolder),
  backupSetPassphrase: (): Promise<void> => ipcRenderer.invoke(Channels.backupSetPassphrase),
  backupNow: (): Promise<void> => ipcRenderer.invoke(Channels.backupNow),
  backupRestore: (): Promise<void> => ipcRenderer.invoke(Channels.backupRestore),
  answerApproval: (id: string, approved: boolean): Promise<void> => ipcRenderer.invoke(Channels.answerApproval, { id, approved }),
  sendAudio: (frame: Float32Array): void => ipcRenderer.send(Sends.audioFrame, frame),
  sendEcho: (frame: Float32Array): void => ipcRenderer.send(Sends.echoFrame, frame),
  moveWindow: (dx: number, dy: number): void => ipcRenderer.send(Sends.moveWindow, { dx, dy }),
  moveEnd: (): void => ipcRenderer.send(Sends.moveEnd),
  micError: (reason: string): void => ipcRenderer.send(Sends.micError, reason),
  onStatus: (callback: (status: Status) => void) => subscribe(Events.status, callback),
  onLine: (callback: (line: Line) => void) => subscribe(Events.line, callback),
  onSpeech: (callback: (cmd: SpeechCommand) => void) => subscribe(Events.speech, callback),
  playDone: (id: string): void => ipcRenderer.send(Sends.playDone, id)
}

contextBridge.exposeInMainWorld('eva', api)

export type EvaApi = typeof api
