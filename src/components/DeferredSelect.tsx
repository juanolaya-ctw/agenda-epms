import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

export type DeferredSelectOption = {
  value: string
  label: ReactNode
}

type DeferredSelectProps = {
  value: string | undefined
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  className?: string
  triggerClassName?: string
  displayLabel: string
  options: DeferredSelectOption[]
  onValueChange: (value: string) => void
}

const ACTIVATION_KEYS = new Set([
  'Enter',
  ' ',
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
])

/**
 * Trigger liviano; monta el Select de Radix solo al editar (clic o teclado).
 * Evita registrar miles de SelectItem en tablas grandes.
 */
export function DeferredSelect({
  value,
  placeholder = '—',
  ariaLabel,
  disabled,
  className,
  triggerClassName,
  displayLabel,
  options,
  onValueChange,
}: DeferredSelectProps) {
  const [editing, setEditing] = useState(false)
  const [open, setOpen] = useState(false)
  const openedOnce = useRef(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pendingFocusRef = useRef(false)

  const finishEditing = (returnFocus = true) => {
    setOpen(false)
    setEditing(false)
    if (returnFocus) pendingFocusRef.current = true
  }

  useEffect(() => {
    if (editing && !openedOnce.current) {
      openedOnce.current = true
      setOpen(true)
    }
    if (!editing) {
      openedOnce.current = false
      setOpen(false)
    }
  }, [editing])

  useEffect(() => {
    if (!editing && pendingFocusRef.current) {
      pendingFocusRef.current = false
      triggerRef.current?.focus()
    }
  }, [editing])

  if (disabled) {
    return (
      <span className={cn('text-sm', className)}>{displayLabel || '—'}</span>
    )
  }

  if (!editing) {
    return (
      <button
        ref={triggerRef}
        type="button"
        className={cn(
          'flex h-8 w-full items-center justify-between gap-1 rounded-md border border-input bg-transparent px-2 text-left text-sm hover:bg-muted/50',
          triggerClassName,
          className,
        )}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        onClick={() => setEditing(true)}
        onKeyDown={(e) => {
          if (!ACTIVATION_KEYS.has(e.key)) return
          e.preventDefault()
          setEditing(true)
        }}
      >
        <span className="min-w-0 truncate">
          {displayLabel || placeholder}
        </span>
        <ChevronDown className="size-3.5 shrink-0 opacity-50" />
      </button>
    )
  }

  return (
    <Select
      value={value}
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) finishEditing(true)
      }}
      onValueChange={(v) => {
        onValueChange(v)
        finishEditing(true)
      }}
    >
      <SelectTrigger
        className={cn('h-8', triggerClassName, className)}
        aria-label={ariaLabel}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}