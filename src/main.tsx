import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import RingOverlay from './RingOverlay.tsx'
import EditorWindow from './EditorWindow.tsx'
import ToastWindow from './ToastWindow.tsx'
import FloatWindow from './FloatWindow.tsx'
import EyedropperWindow from './EyedropperWindow.tsx'
import VoiceIslandWindow from './VoiceIslandWindow.tsx'
import { installGlobalButtonSfx, warmupSfx } from '@/lib/sfx'
import { initTheme } from '@/lib/theme'

initTheme()
installGlobalButtonSfx()
warmupSfx()

const win = new URLSearchParams(window.location.search).get('window')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {win === 'ring' ? (
      <RingOverlay />
    ) : win === 'editor' ? (
      <EditorWindow />
    ) : win === 'toast' ? (
      <ToastWindow />
    ) : win === 'float' ? (
      <FloatWindow />
    ) : win === 'eyedropper' ? (
      <EyedropperWindow />
    ) : win === 'voice' ? (
      <VoiceIslandWindow />
    ) : (
      <App />
    )}
  </StrictMode>,
)
