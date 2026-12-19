import { createContext, forwardRef, useContext, type HTMLAttributes } from 'react'
import { GridImageProvider } from './GridImage'
import styles from './VirtualGridViewport.module.css'

export const GridInnerHeight = createContext(0)

// A stable inner element keeps the visible images mounted as more rows arrive.
export const GridInner = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function GridInner(
  { style, ...rest }, ref
) {
  const height = useContext(GridInnerHeight)
  return <div ref={ref} {...rest} className={[styles.inner, rest.className].filter(Boolean).join(' ')}
    style={{ ...style, height, width: undefined }} />
})

/** Keep react-window's computed dimensions, but own the scroll policy locally. */
const VirtualGridViewport = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function VirtualGridViewport({ style, className = '', children, ...props }, ref) {
    return <div {...props} ref={ref} className={`${styles.root} ${className}`}
      style={{ ...style, overflow: undefined }}>
      <GridImageProvider>{children}</GridImageProvider>
    </div>
  }
)

export default VirtualGridViewport
