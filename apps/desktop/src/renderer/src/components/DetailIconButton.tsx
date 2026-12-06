import { forwardRef, type ComponentPropsWithoutRef } from 'react'
import IconButton from './IconButton'
import styles from './DetailIconButton.module.css'

type DetailIconButtonProps = ComponentPropsWithoutRef<typeof IconButton> & { compact?: boolean }

export default forwardRef<HTMLButtonElement, DetailIconButtonProps>(function DetailIconButton({
  compact = false,
  className = '',
  ...props
}, ref): JSX.Element {
  return (
    <IconButton
      {...props}
      ref={ref}
      className={`${styles.root}${compact ? ` ${styles.compact}` : ''}${className ? ` ${className}` : ''}`}
    />
  )
})
