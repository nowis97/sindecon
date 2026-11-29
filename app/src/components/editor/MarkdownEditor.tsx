import { useEffect, useRef } from 'react'
import { Crepe } from '@milkdown/crepe'
import {
  LanguageDescription,
  LanguageSupport,
  StreamLanguage,
} from '@codemirror/language'
import { Editor, editorViewCtx } from '@milkdown/core'

import '@milkdown/crepe/theme/common/style.css'
import '@milkdown/crepe/theme/frame.css'

import { compressImage } from '../../utils/imageCompress'
import { createAssetFromFile, getAssetBlob } from '../../db/assets'
import { imageAssetPlugin } from './imageAssetView'
import { wikiLinkPlugin } from './wikiLinkPlugin'

let mermaidCounter = 0

const plainLanguage = (name: string, alias: string[] = []) =>
  LanguageDescription.of({
    name,
    alias,
    load: async () =>
      new LanguageSupport(StreamLanguage.define({ token: () => null })),
  })

const imageAssetFeature = (editor: Editor) => {
  editor.use(imageAssetPlugin)
}

/** Imperative handle expuesto al padre para insertar wiki-links en el cursor. */
export interface MarkdownEditorHandle {
  insertAtCursor(text: string): void
  focus(): void
  getMarkdown(): string
}

interface MarkdownEditorProps {
  /** id del nodo dueño del artículo. Se captura en mount para evitar
   *  que un markdownUpdated tardío guarde el body viejo sobre el nuevo. */
  nodeId: string
  defaultValue: string
  onChange: (nodeId: string, markdown: string) => void
  onWikiLinkClick: (uuid: string) => void
  editorRef?: React.MutableRefObject<MarkdownEditorHandle | null>
}

export function MarkdownEditor({
  nodeId,
  defaultValue,
  onChange,
  onWikiLinkClick,
  editorRef,
}: MarkdownEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const onChangeRef = useRef(onChange)
  const onWikiClickRef = useRef(onWikiLinkClick)
  const activeObjectUrlsRef = useRef<Set<string>>(new Set())
  // CRÍTICO: capturar nodeId UNA vez al mount. NO reasignar en cada render.
  // Si reasignáramos, el editor viejo durante el swap heredaría el nodeId
  // del nuevo artículo y un markdownUpdated tardío sobreescribiría el
  // contenido recién sembrado del nuevo (ver git blame).
  const nodeIdRef = useRef(nodeId)
  onChangeRef.current = onChange
  onWikiClickRef.current = onWikiLinkClick

  useEffect(() => {
    if (!hostRef.current) return

    const onChangeForNode = (_id: string, md: string) => {
      // Usa el nodeId de la instancia actual del editor, no el del padre.
      // El padre podría haber cambiado a otro artículo durante un swap,
      // pero ESTE editor debe seguir guardando bajo su propio nodeId.
      void _id
      onChangeRef.current(nodeIdRef.current, md)
    }

    const crepe = new Crepe({
      root: hostRef.current,
      defaultValue,
      features: {
        [Crepe.Feature.AI]: false,
        [Crepe.Feature.Latex]: false,
      },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: {
          text: "Escribe apuntes clínicos o usa '/' para insertar bloques…",
          mode: 'doc',
        },
        [Crepe.Feature.CodeMirror]: {
          languages: [
            plainLanguage('mermaid'),
            plainLanguage('JavaScript', ['js']),
            plainLanguage('TypeScript', ['ts']),
            plainLanguage('Python', ['py']),
            plainLanguage('Bash', ['sh']),
          ],
          renderPreview: (language, content, applyPreview) => {
            if (language !== 'mermaid' || !content.trim()) return null
            void (async () => {
              try {
                const { default: mermaid } = await import('mermaid')
                const { svg } = await mermaid.render(
                  `mmd-${++mermaidCounter}`,
                  content,
                )
                applyPreview(svg)
              } catch {
                applyPreview('<p>Error de sintaxis mermaid</p>')
              }
            })()
          },
        },
        [Crepe.Feature.ImageBlock]: {
          onUpload: async (file: File) => {
            const compressed = await compressImage(file)
            const { id } = await createAssetFromFile(compressed)
            return `asset://${id}`
          },
          proxyDomURL: async (url: string) => {
            if (url.startsWith('asset://')) {
              const id = url.slice('asset://'.length)
              const blob = await getAssetBlob(id)
              if (blob) {
                const objectUrl = URL.createObjectURL(blob)
                activeObjectUrlsRef.current.add(objectUrl)
                return objectUrl
              }
            }
            return url
          },
        },
      },
    })
      .addFeature(imageAssetFeature)
      .addFeature((editor) => editor.use(wikiLinkPlugin(onWikiClickRef.current)))

    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let latestMarkdown: string | null = null
    let isReady = false
    let isDirty = false
    let hasUserEdited = false

    const host = hostRef.current
    const markUserEdited = () => {
      hasUserEdited = true
    }
    host.addEventListener('beforeinput', markUserEdited)
    host.addEventListener('paste', markUserEdited)
    host.addEventListener('drop', markUserEdited)

    crepe.on((listener) => {
      listener.markdownUpdated((_ctx, md) => {
        // Ignorar el evento inicial de Milkdown antes de que el editor
        // termine de cargar el defaultValue: si no, se guarda un body vacío.
        if (!isReady) return
        // Un artículo con contenido no puede quedar vacío por un evento
        // programático de inicialización; solo tras una acción del usuario.
        if (!hasUserEdited && md.trim() === '' && defaultValue.trim() !== '') {
          return
        }
        isDirty = true
        latestMarkdown = md
        if (debounceTimer) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => {
          onChangeForNode(nodeIdRef.current, md)
          latestMarkdown = null
          isDirty = false
        }, 150)
      })
    })

    crepe.create().then(() => {
      isReady = true
      if (!editorRef) return
      editorRef.current = {
        insertAtCursor: (text: string) => {
          crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx)
            if (!view) return
            const { from, to } = view.state.selection
            const tr = view.state.tr.insertText(text, from, to)
            view.dispatch(tr)
            view.focus()
            try {
              const md = crepe.getMarkdown()
              onChangeForNode(nodeIdRef.current, md)
              latestMarkdown = null
              isDirty = false
            } catch {}
          })
        },
        focus: () => {
          crepe.editor.action((ctx) => {
            const view = ctx.get(editorViewCtx)
            view?.focus()
          })
        },
        getMarkdown: () => crepe.getMarkdown(),
      }
    })

    return () => {
      host.removeEventListener('beforeinput', markUserEdited)
      host.removeEventListener('paste', markUserEdited)
      host.removeEventListener('drop', markUserEdited)
      if (debounceTimer) clearTimeout(debounceTimer)
      // Al desmontar (p. ej. al volver atrás) hay que guardar el contenido
      // actual del editor, pero solo si hubo un cambio real. Si el editor
      // aún no terminó de inicializar, no se guarda nada.
      if (isReady && isDirty) {
        let markdownToSave = latestMarkdown
        if (markdownToSave === null) {
          try {
            markdownToSave = crepe.getMarkdown()
          } catch {}
        }
        if (markdownToSave !== null) {
          onChangeForNode(nodeIdRef.current, markdownToSave)
          latestMarkdown = null
          isDirty = false
        }
      }
      if (editorRef) editorRef.current = null
      crepe.destroy()
      activeObjectUrlsRef.current.forEach((url) => {
        try {
          URL.revokeObjectURL(url)
        } catch {}
      })
      activeObjectUrlsRef.current.clear()
    }
    // defaultValue es solo el valor inicial; el padre fuerza remonte con key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <div ref={hostRef} className="editor-host" />
}