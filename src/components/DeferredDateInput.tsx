import { useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

type DeferredDateInputProps = {
  /** Valor YYYY-MM-DD mostrado / guardado. */
  value: string
  ariaLabel?: string
  disabled?: boolean
  className?: string
  emptyLabel?: string
  onCommit: (ymd: string) => void | Promise<void>
}

const ACTIVATION_KEYS = new Set(['Enter', ' '])

/**
 * Muestra texto/botón; monta `<input type="date">` solo al editar (clic o teclado).
 */
export function DeferredDateInput({
  value,
  ariaLabel,
  disabled,
  className,
  emptyLabel = '—',
  onCommit,
}: DeferredDateInputProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const inputRef = useRef<HTMLInputElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pendingFocusRef = useRef(false)

  useEffect(() => {
    if (!editing) setDraft(value)
  }, [value, editing])

  useEffect(() => {
    if (editing) inputRef.current?.focus()
  }, [editing])

  useEffect(() => {
    if (!editing && pendingFocusRef.current) {
      pendingFocusRef.current = false
      triggerRef.current?.focus()
    }
  }, [editing])

  if (disabled) {
    return (
      <span className={cn('text-sm', className)}>{value || emptyLabel}</span>
    )
  }

  if (!editing) {
    return (
      <button
        ref={triggerRef}
        type="button"
        className={cn(
          'flex h-8 min-w-[8.5rem] items-center rounded-md border border-input bg-transparent px-2 text-left text-sm hover:bg-muted/50',
          className,
        )}
        aria-label={ariaLabel}
        onClick={() => setEditing(true)}
        onKeyDown={(e) => {
          if (!ACTIVATION_KEYS.has(e.key)) return
          e.preventDefault()
          setEditing(true)
        }}
      >
        {value || emptyLabel}
      </button>
    )
  }

  return (
    <Input
      ref={inputRef}
      type="date"
      className={cn('h-8 w-[9.5rem]', className)}
      aria-label={ariaLabel}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft
        setEditing(false)
        if (next !== value) void onCommit(next)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur()
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          setDraft(value)
          pendingFocusRef.current = true
          setEditing(false)
        }
      }}
    />
  )
}