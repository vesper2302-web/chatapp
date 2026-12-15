// @vitest-environment jsdom

import { expect, it, vi } from 'vitest'
import { matchesEditorText, readEditorText, setContentEditableText } from './contentEditable'

it('writes literal text as editor paragraphs and dispatches only post-edit events', () => {
  document.body.innerHTML = '<div contenteditable="true"><p>old text</p></div>'
  const editor = document.querySelector<HTMLElement>('div')!
  const beforeInput = vi.fn()
  const input = vi.fn(() => readEditorText(editor))
  const change = vi.fn()
  editor.addEventListener('beforeinput', beforeInput)
  editor.addEventListener('input', input)
  editor.addEventListener('change', change)

  setContentEditableText(editor, 'A <tag>\r\n\rB\n\nC')

  expect(editor.innerHTML).toBe('<p>A &lt;tag&gt;</p><p><br></p><p>B</p><p><br></p><p>C</p>')
  expect(beforeInput).not.toHaveBeenCalled()
  expect(input).toHaveReturnedWith('A <tag>\n\nB\n\nC')
  expect(input).toHaveBeenCalledTimes(1)
  expect(change).toHaveBeenCalledTimes(1)
})

it('reads paragraph boundaries and soft breaks even when rendered text adds blank lines', () => {
  document.body.innerHTML = '<div contenteditable="true"><p>A&nbsp;<strong>B</strong></p><p><br></p><p>C<br>D<br class="ProseMirror-trailingBreak"></p></div>'
  const editor = document.querySelector<HTMLElement>('div')!
  Object.defineProperty(editor, 'innerText', { value: 'A B\n\n\nC\nD' })

  expect(readEditorText(editor)).toBe('A\u00a0B\n\nC\nD')
  expect(matchesEditorText(editor, 'A B\r\n\r\nC\rD')).toBe(true)
  expect(matchesEditorText(editor, 'A B\nC\nD')).toBe(false)
})
