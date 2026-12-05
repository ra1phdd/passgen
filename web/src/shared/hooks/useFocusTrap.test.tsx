// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { useFocusTrap } from './useFocusTrap'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const roots: Root[] = []
const containers: HTMLElement[] = []

function TrapHarness({ withHeading = false }: { withHeading?: boolean }) {
  const ref = useFocusTrap<HTMLDivElement>()
  return (
    <div ref={ref} role="dialog">
      {withHeading && <h2 tabIndex={-1} data-dialog-initial-focus>Dialog heading</h2>}
      <button type="button">First</button>
      <button type="button">Last</button>
    </div>
  )
}

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()))
  containers.splice(0).forEach((container) => container.remove())
})

describe('useFocusTrap', () => {
  it('focuses the first control and wraps Tab in both directions', () => {
    const outside = document.createElement('button')
    outside.textContent = 'Outside'
    document.body.append(outside)
    outside.focus()
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container, outside)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<TrapHarness />))
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')]
    expect(document.activeElement).toBe(buttons[0])

    buttons[1].focus()
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => buttons[1].dispatchEvent(tab))
    expect(tab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(buttons[0])

    buttons[0].focus()
    const reverseTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    act(() => buttons[0].dispatchEvent(reverseTab))
    expect(reverseTab.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(buttons[1])
  })

  it('restores the element that was focused before the dialog opened', () => {
    const outside = document.createElement('button')
    document.body.append(outside)
    outside.focus()
    const container = document.createElement('div')
    document.body.append(container)
    containers.push(container, outside)
    const root = createRoot(container)
    roots.push(root)

    act(() => root.render(<TrapHarness />))
    act(() => root.unmount())

    expect(document.activeElement).toBe(outside)
  })

  it('starts on a marked non-interactive heading and keeps Tab inside the modal', () => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<TrapHarness withHeading />))
    const heading = container.querySelector('h2')!
    expect(document.activeElement).toBe(heading)

    act(() => heading.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })))
    expect(document.activeElement).toBe(container.querySelector('button'))
  })

  it('locks background scroll until all open dialogs close', () => {
    const container = document.body.appendChild(document.createElement('div'))
    containers.push(container)
    const root = createRoot(container)
    roots.push(root)
    act(() => root.render(<><TrapHarness /><TrapHarness /></>))
    expect(document.body.style.overflow).toBe('hidden')
    act(() => root.render(<><TrapHarness /></>))
    expect(document.body.style.overflow).toBe('hidden')
    act(() => root.render(null))
    expect(document.body.style.overflow).toBe('')
  })
})
