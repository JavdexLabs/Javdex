import ScrollViewport from './ScrollViewport'
import { useState, type ReactNode, type RefObject } from 'react'
import { DetailFooterContext } from './DetailFooterContext'
import styles from './DetailScrollBody.module.css'

interface DetailScrollBodyProps {
  scrollRef?: RefObject<HTMLDivElement>
  children: ReactNode
}

/** Shared scroll container for entity detail pages. */
export default function DetailScrollBody({
  scrollRef,
  children
}: DetailScrollBodyProps): JSX.Element {
  const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null)
  return (
    <DetailFooterContext.Provider value={footerHost}>
      <div className={styles.shell}>
        <ScrollViewport variant="scroll" ref={scrollRef}>
          <div data-page-content className={styles.content}>
            {children}
          </div>
        </ScrollViewport>
        <div ref={setFooterHost} className={styles.footer} />
      </div>
    </DetailFooterContext.Provider>
  )
}
