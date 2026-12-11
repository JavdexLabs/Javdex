import { createContext } from 'react'

// An expanded player's menus are portaled to the document, outside its local palette.
export const ControlSurfaceContext = createContext<'playback' | undefined>(undefined)
