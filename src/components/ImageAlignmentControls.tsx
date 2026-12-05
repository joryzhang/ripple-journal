import { AlignCenter, AlignLeft, AlignRight } from 'lucide-react'
import type { ImageAlignment } from '../image-alignment'
import './image-alignment-controls.css'

type ImageAlignmentControlsProps = {
  value: ImageAlignment
  onChange: (alignment: ImageAlignment) => void
}

const options = [
  { value: 'left', label: '图片居左', Icon: AlignLeft },
  { value: 'center', label: '图片居中', Icon: AlignCenter },
  { value: 'right', label: '图片居右', Icon: AlignRight },
] as const

export default function ImageAlignmentControls({ value, onChange }: ImageAlignmentControlsProps) {
  return (
    <div className="image-alignment-controls" role="toolbar" aria-label="图片对齐">
      {options.map(({ value: alignment, label, Icon }) => (
        <button
          key={alignment}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={value === alignment}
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
            buttons[next]?.focus({ preventScroll: true })
          }}
        >
          <Icon size={16} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}
