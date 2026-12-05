import { AlignCenter, AlignLeft, AlignRight } from 'lucide-react'
import type { TextAlignment } from '../text-alignment'
import './image-alignment-controls.css'
import './text-alignment-controls.css'

export type { TextAlignment } from '../text-alignment'

type TextAlignmentControlsProps = {
  value: TextAlignment | null
  onChange: (alignment: TextAlignment) => void
  disabled?: boolean
}

const options = [
  { value: 'left', label: '文字居左', Icon: AlignLeft },
  { value: 'center', label: '文字居中', Icon: AlignCenter },
  { value: 'right', label: '文字居右', Icon: AlignRight },
] as const

export default function TextAlignmentControls({
  value,
  onChange,
  disabled = false,
}: TextAlignmentControlsProps) {
  return (
    <div
      className="image-alignment-controls text-alignment-controls"
      role="toolbar"
      aria-label="文字对齐"
      aria-disabled={disabled || undefined}
    >
      {options.map(({ value: alignment, label, Icon }) => (
        <button
          key={alignment}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={value === alignment}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChange(alignment)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            const buttons = event.currentTarget.parentElement?.querySelectorAll('button')
            if (!buttons) return
            const index = options.findIndex((option) => option.value === alignment)
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? options.length - 1
                  : (index + (event.key === 'ArrowRight' ? 1 : -1) + options.length) %
                    options.length
            buttons[next]?.focus()
          }}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}
