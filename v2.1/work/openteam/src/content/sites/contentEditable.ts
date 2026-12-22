export function setContentEditableText(editor: HTMLElement, content: string): void {
  editor.focus()
  const text = normalizeLineEndings(content)
  if (editor instanceof HTMLTextAreaElement) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, text)
  } else {
    const blocks = text.split('\n').map(line => {
      const paragraph = editor.ownerDocument.createElement('p')
      if (line) paragraph.textContent = line
      else paragraph.append(editor.ownerDocument.createElement('br'))
      return paragraph
    })
    editor.replaceChildren(...blocks)
  }

  // The edit is already applied. A beforeinput listener could apply it a second time.
  editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }))
  editor.dispatchEvent(new Event('change', { bubbles: true }))
}

export function readEditorText(editor: HTMLElement, options: { normalizeNbsp?: boolean } = {}): string {
  const raw = editor instanceof HTMLTextAreaElement
    ? editor.value
    : readParagraphs(editor) ?? editor.innerText ?? editor.textContent ?? ''
  const text = options.normalizeNbsp ? raw.replace(/\u00a0/g, ' ') : raw
  return normalizeLineEndings(text).trim()
}

export function matchesEditorText(editor: HTMLElement, content: string): boolean {
  return readEditorText(editor, { normalizeNbsp: true }) === normalizeLineEndings(content).replace(/\u00a0/g, ' ').trim()
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function readParagraphs(editor: HTMLElement): string | undefined {
  const blocks = [...editor.children]
  if (!blocks.length || !blocks.every(block => block.matches('p, div')) ||
      [...editor.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())) return undefined
  return blocks.map(block => {
    if (block.childNodes.length === 1 && block.firstElementChild?.matches('br')) return ''
    return readInlineText(block)
  }).join('\n')
}

function readInlineText(node: Node): string {
  if (node instanceof Element && node.matches('br')) {
    return node.classList.contains('ProseMirror-trailingBreak') ? '' : '\n'
  }
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  return [...node.childNodes].map(readInlineText).join('')
}
