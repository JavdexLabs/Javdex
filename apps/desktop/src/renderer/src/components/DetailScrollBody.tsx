import ScrollViewport from './ScrollViewport'
import { useState, type ReactNode, type RefObject } from 'react'
import BackButton from './BackButton'
import { DetailFooterContext } from './DetailFooterContext'
import styles from './DetailScrollBody.module.css'

interface DetailScrollBodyProps {
  onBack?: () => void
  scrollRef?: RefObject<HTMLDivElement>
  children: ReactNode
}

/** Shared scroll container for entity detail pages. */
export default function DetailScrollBody({
  onBack,
  scrollRef,
  children
}: DetailScrollBodyProps): JSX.Element {
  const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null)
  return (
    <DetailFooterContext.Provider value={footerHost}>
      <div className={styles.shell}>
        <ScrollViewport variant="scroll" ref={scrollRef}>
          <div data-page-content className={styles.content}>
            {onBack && (
              <div className={styles.header}>
                <BackButton variant="inline" onClick={onBack} />
              </div>
            )}
            {children}
          </div>
        </ScrollViewport>
        <div ref={setFooterHost} className={styles.footer} />
      </div>
    </DetailFooterContext.Provider>
  )
}
