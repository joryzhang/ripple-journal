import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { EditorContent, useEditor, useEditorState } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Placeholder from '@tiptap/extension-placeholder'
import Typography from '@tiptap/extension-typography'
import AlignedImage from './aligned-image'
import TableOfContents, {
  ContentsListItem,
  ContentsParagraph,
  ContentsTaskItem,
} from './editor-table-of-contents'
import { AlignedHeading } from './aligned-text'
import { TableKit } from '@tiptap/extension-table'
import { TaskList } from '@tiptap/extension-list'
import { Markdown as MarkdownExtension } from '@tiptap/markdown'
import { MarkdownPaste } from './editor-markdown-paste'
import { NodeSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import type { EditorProps } from '@tiptap/pm/view'
import {
  ArrowLeft,
  ArrowUpRight,
  Bold,
  Check,
  ChevronDown,
  CloudUpload as CloudCheck,
  Code2,
  Crop,
  Download,
  Eye,
  Feather,
  FileText,
  FolderOpen,
  Heading2,
  HelpCircle,
  Italic,
  ImagePlus,
  Link2,
  List,
  ListOrdered,
  ListTree,
  LockKeyhole,
  Maximize2,
  Minimize2,
  Plus,
  Quote,
  Redo2,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react'
import { DeletePostDialog, Markdown, Modal, RippleMark, useBlog } from './App'
import { categories, dateLabel, localDate, readMinutes } from './data'
import type { Post } from './data'
import { prepareCoverImage } from './cover-image'
import { cropCoverImage } from './cover-crop'
import type { CoverCrop } from './cover-crop'
import CoverCropEditor from './components/CoverCropEditor'
import { LegacyPostConflictError, samePostContent } from './posts-client'
import { postMediaPath } from './post-media'
import {
  ImageUploadBookmark,
  imageAnchorKey,
  mapSourceImageAnchor,
  transferredImageFiles,
  validateImageFiles,
  uploadInlineImage,
  imageDescription,
  sourceDropPosition,
} from './inline-images'
import type { ImageAnchor } from './inline-images'
import ImageLightbox from './components/ImageLightbox'
import type { ImageLightboxImage } from './components/ImageLightbox'
import ImageAlignmentControls from './components/ImageAlignmentControls'
import type { ImageAlignment } from './image-alignment'
import TextAlignmentControls from './components/TextAlignmentControls'
import { selectedTextAlignment, selectedTextBlocks } from './editor-text-alignment'
import type { TextAlignment } from './editor-text-alignment'
import './editor.css'

type Draft = Post & { updatedAt: string; legacyConflict?: boolean }
const slashCommands = ['heading', 'bullet', 'quote', 'code', 'toc'] as const
type SlashCommand = (typeof slashCommands)[number]
const legacyConflictMessage =
  '这份本机备份缺少版本记录，内容与服务器文章不同。请先导出备份，或另存为新草稿；原文章不会被覆盖。'

function restoreDraft(saved: Draft, remote?: Post): Draft {
  if (saved.revision !== undefined || !remote) return saved
  if (samePostContent(saved, remote))
    return { ...saved, revision: remote.revision, legacyConflict: false }
  return { ...saved, legacyConflict: true }
}
const DRAFTS_KEY = 'ripple.drafts.v1'
const ACTIVE_KEY = 'ripple.active-draft.v1'
function getDrafts(): Draft[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(DRAFTS_KEY) || '[]')
    return Array.isArray(value)
      ? value.filter(
          (d) =>
            d &&
            typeof d.id === 'string' &&
            typeof d.content === 'string' &&
            typeof d.title === 'string' &&
            typeof d.updatedAt === 'string' &&
            categories.includes(d.category),
        )
      : []
  } catch {
    return []
  }
}
function blankDraft(): Draft {
  return {
    // randomUUID requires HTTPS, while getRandomValues also works over HTTP.
    id:
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
            byte.toString(16).padStart(2, '0'),
          ).join(''),
    title: '',
    content: '',
    excerpt: '',
    category: '生活随笔',
    date: localDate(),
    image: '',
    published: false,
    visibility: 'public',
    updatedAt: new Date().toISOString(),
  }
}

function EditorWorkspace({ postId }: { postId?: string }) {
  const { posts, savePost, notify, publicOrigin } = useBlog()
  const navigate = useNavigate()
  const [draft, setDraft] = useState<Draft>(() => {
    const drafts = getDrafts()
    if (postId) {
      const saved = drafts.find((d) => d.id === postId)
      if (saved)
        return restoreDraft(
          saved,
          posts.find((p) => p.id === postId),
        )
      const post = posts.find((p) => p.id === postId)
      if (post) return { ...post, updatedAt: new Date().toISOString() }
    }
    if (!postId) {
      try {
        const active = localStorage.getItem(ACTIVE_KEY)
        const saved = drafts.find((d) => d.id === active)
        if (saved)
          return restoreDraft(
            saved,
            posts.find((p) => p.id === saved.id),
          )
      } catch {
        /* Start a fresh draft. */
      }
    }
    return blankDraft()
  })
  const [mode, setMode] = useState<'visual' | 'source' | 'preview'>('visual')
  const [focus, setFocus] = useState(false)
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [draftList, setDraftList] = useState<Draft[]>([])
  const localDraftIds = useRef(new Set<string>())
  const [help, setHelp] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [serverSaved, setServerSaved] = useState(false)
  const [coverBusy, setCoverBusy] = useState(false)
  const [coverError, setCoverError] = useState('')
  const [coverEditing, setCoverEditing] = useState<{
    source: string
    draftId: string
    initialCrop?: CoverCrop
  } | null>(null)
  const [imageProgress, setImageProgress] = useState('')
  const [imageError, setImageError] = useState('')
  const [imageToView, setImageToView] = useState<ImageLightboxImage | null>(null)
  const imageReturnFocus = useRef<HTMLElement | null>(null)
  const imageSelectionToRestore = useRef<number | null>(null)
  const imageBusy = !!imageProgress
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkValue, setLinkValue] = useState('')
  const [storageError, setStorageError] = useState(false)
  const [slashMenu, setSlashMenu] = useState<{ top: number; left: number } | null>(null)
  const [activeSlash, setActiveSlash] = useState(0)
  const slashState = useRef({ open: false, index: 0 })
  slashState.current = { open: slashMenu !== null, index: activeSlash }
  const blockCommand = useRef<(kind: SlashCommand) => void>(() => {})
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const sourceRef = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const coverFileRef = useRef<HTMLInputElement>(null)
  const cropEditorRef = useRef<HTMLDivElement>(null)
  const coverActionRef = useRef<HTMLButtonElement>(null)
  const coverRestoreFocus = useRef(false)
  const imageFileRef = useRef<HTMLInputElement>(null)
  const imageJob = useRef<{
    controller: AbortController
    draftId: string
    kind: 'visual' | 'source'
    anchor: ImageAnchor | null
  } | null>(null)
  const insertImagesRef = useRef<
    (files: File[], kind: 'visual' | 'source', position?: number) => void
  >(() => {})
  const coverRequest = useRef(0)
  const draftRef = useRef(draft)
  const savingRef = useRef(false)
  draftRef.current = draft
  const persist = (value: Draft) => {
    try {
      const stored = getDrafts()
      localStorage.setItem(
        DRAFTS_KEY,
        JSON.stringify([value, ...stored.filter((d) => d.id !== value.id)]),
      )
      localStorage.setItem(ACTIVE_KEY, value.id)
      setStorageError(false)
      return true
    } catch {
      setStorageError(true)
      return false
    }
  }
  useEffect(() => {
    persist(draft)
  }, [draft])
  useLayoutEffect(() => {
    if (coverEditing) cropEditorRef.current?.scrollIntoView({ block: 'nearest' })
    else if (coverRestoreFocus.current) {
      coverRestoreFocus.current = false
      if (publishing) coverActionRef.current?.focus({ preventScroll: true })
    }
  }, [coverEditing, publishing])
  useEffect(
    () => () => {
      coverRequest.current += 1
      imageJob.current?.controller.abort()
      imageJob.current = null
    },
    [],
  )

  const openEditorImage: NonNullable<EditorProps['handleClickOn']> = (
    view,
    _position,
    node,
    nodePosition,
    event,
    direct,
  ) => {
    if (
      !direct ||
      node.type.name !== 'image' ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return false
    if (typeof node.attrs.src !== 'string' || !node.attrs.src) return false
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, nodePosition)))
    view.focus()
    imageSelectionToRestore.current = nodePosition
    imageReturnFocus.current = view.dom
    setImageToView({
      src: postMediaPath(node.attrs.src, publicOrigin),
      alt: node.attrs.alt || '正文图片',
    })
    return true
  }
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
        paragraph: false,
        listItem: false,
        link: { openOnClick: false, HTMLAttributes: { rel: 'noopener noreferrer' } },
      }),
      ContentsParagraph,
      AlignedHeading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
      ContentsListItem,
      Placeholder.configure({ placeholder: '从一句话开始，让思绪慢慢流淌…' }),
      Typography,
      MarkdownExtension,
      MarkdownPaste,
      TableOfContents,
      AlignedImage.configure({ publicOrigin }),
      ImageUploadBookmark,
      TableKit.configure({ table: { resizable: false } }),
      TaskList,
      ContentsTaskItem.configure({ nested: true }),
    ],
    content: draft.content,
    contentType: 'markdown',
    editorProps: {
      attributes: {
        class: 'prose tiptap-writing',
        'aria-label': '文章正文',
        'data-testid': 'visual-editor',
      },
      handleClickOn: openEditorImage,
      handleDoubleClickOn: openEditorImage,
      handleTripleClickOn: openEditorImage,
      handlePaste: (_view, event) => {
        const files = transferredImageFiles(event.clipboardData)
        if (!files.length) return false
        insertImagesRef.current(files, 'visual')
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false
        const files = transferredImageFiles(event.dataTransfer)
        if (!files.length) return false
        const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        insertImagesRef.current(files, 'visual', position)
        return true
      },
      handleKeyDown: (_view, event) => {
        if (!slashState.current.open) return false
        if (event.key === 'Escape') {
          setSlashMenu(null)
          return true
        }
        if (event.key === 'ArrowDown') {
          setActiveSlash((index) => (index + 1) % slashCommands.length)
          return true
        }
        if (event.key === 'ArrowUp') {
          setActiveSlash((index) => (index + slashCommands.length - 1) % slashCommands.length)
          return true
        }
        if (event.key === 'Enter') {
          blockCommand.current(slashCommands[slashState.current.index])
          return true
        }
        return false
      },
    },
    onUpdate: ({ editor }) => {
      setDraft((current) => ({
        ...current,
        content: editor.getMarkdown(),
        updatedAt: new Date().toISOString(),
      }))
      const selection = editor.state.selection
      if (selection.$from.parent.textContent === '/') {
        const position = editor.view.coordsAtPos(selection.from)
        setSlashMenu({
          top: Math.max(8, Math.min(position.bottom + 8, innerHeight - 305)),
          left: Math.min(position.left, innerWidth - 265),
        })
        setActiveSlash(0)
      } else setSlashMenu(null)
    },
    immediatelyRender: false,
  })
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor) return null
      const selection = editor.state.selection
      const image =
        selection instanceof NodeSelection && selection.node.type.name === 'image'
          ? selection.node
          : null
      const alignment = image?.attrs.alignment
      const textAlignment = selectedTextAlignment(editor.state)
      return {
        bold: editor.isActive('bold'),
        italic: editor.isActive('italic'),
        heading: editor.isActive('heading'),
        bullet: editor.isActive('bulletList'),
        ordered: editor.isActive('orderedList'),
        quote: editor.isActive('blockquote'),
        code: editor.isActive('codeBlock'),
        link: editor.isActive('link'),
        imageSelected: !!image,
        textAlignment: textAlignment.value,
        textAlignmentAvailable: textAlignment.available,
        imageAlignment: (alignment === 'center' || alignment === 'right'
          ? alignment
          : 'left') as ImageAlignment,
      }
    },
  })
  const changeImageAlignment = (alignment: ImageAlignment) => {
    if (!editor) return
    const selection = editor.state.selection
    if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image') return
    if (selection.node.attrs.alignment === alignment) return
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.updateAttributes('image', { alignment })
  }
  const changeTextAlignment = (alignment: TextAlignment) => {
    if (!editor) return
    const blocks = selectedTextBlocks(editor.state).filter(
      ({ node }) => (node.attrs.textAlign || 'left') !== alignment,
    )
    if (!blocks.length) return
    const transaction = closeHistory(editor.state.tr)
    for (const { node, position } of blocks) {
      transaction.setNodeMarkup(position, undefined, { ...node.attrs, textAlign: alignment })
    }
    editor.view.dispatch(transaction)
    editor.view.dispatch(closeHistory(editor.state.tr))
  }
  const closeEditorImage = () => {
    const selection = editor?.state.selection
    if (selection instanceof NodeSelection && selection.node.type.name === 'image')
      imageSelectionToRestore.current = selection.from
    setImageToView(null)
  }
  useLayoutEffect(() => {
    if (imageToView || !editor || imageSelectionToRestore.current === null) return
    const position = imageSelectionToRestore.current
    imageSelectionToRestore.current = null
    if (editor.state.doc.nodeAt(position)?.type.name !== 'image') return
    // Restore after the dialog's layout cleanup has returned native browser focus.
    editor.view.dispatch(
      editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)),
    )
    editor.view.focus()
  }, [imageToView, editor])
  useEffect(() => {
    const resizeTitle = () => {
      if (titleRef.current) {
        titleRef.current.style.height = 'auto'
        titleRef.current.style.height = `${titleRef.current.scrollHeight}px`
      }
    }
    resizeTitle()
    window.addEventListener('resize', resizeTitle)
    return () => window.removeEventListener('resize', resizeTitle)
  }, [draft.title])
  useEffect(() => {
    if (sourceRef.current) {
      sourceRef.current.style.height = 'auto'
      sourceRef.current.style.height = `${Math.max(420, sourceRef.current.scrollHeight)}px`
    }
  }, [draft.content, mode])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.image-lightbox[open]')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault()
        if (draftRef.current.published) {
          if (persist(draftRef.current)) notify('修改已保留在本机，点击“更新文章”后同步到服务器')
        } else void saveDraft()
      }
      if (e.key === 'Escape') setFocus(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [notify])
  const changeMode = (next: typeof mode) => {
    if (imageJob.current) return
    if (mode === 'source' && editor)
      editor.commands.setContent(draft.content, { contentType: 'markdown', emitUpdate: false })
    setMode(next)
    setSlashMenu(null)
  }
  const updateDraft = (patch: Partial<Draft>) => {
    const job = imageJob.current
    if (typeof patch.content === 'string' && job?.kind === 'source' && job.anchor)
      job.anchor = mapSourceImageAnchor(job.anchor, draftRef.current.content, patch.content)
    const value = { ...draftRef.current, ...patch, updatedAt: new Date().toISOString() }
    draftRef.current = value
    setDraft(value)
  }
  const cancelImageUpload = () => {
    imageJob.current?.controller.abort()
    imageJob.current = null
    if (editor && !editor.isDestroyed)
      editor.view.dispatch(editor.state.tr.setMeta(imageAnchorKey, null))
    setImageProgress('')
    setImageError('')
  }
  const insertImages = async (files: File[], kind: 'visual' | 'source', position?: number) => {
    if (!files.length) return
    if (imageJob.current) {
      notify('图片正在上传，完成后可以继续添加。')
      return
    }
    setImageError('')
    try {
      validateImageFiles(files)
    } catch (reason) {
      setImageError(reason instanceof Error ? reason.message : '请选择有效的图片。')
      return
    }
    if (!editor || editor.isDestroyed || (kind === 'source' && !sourceRef.current)) return
    const job = {
      controller: new AbortController(),
      draftId: draftRef.current.id,
      kind,
      anchor:
        kind === 'source'
          ? { from: sourceRef.current!.selectionStart, to: sourceRef.current!.selectionEnd }
          : (null as ImageAnchor | null),
    }
    imageJob.current = job
    if (kind === 'visual') {
      const anchor =
        position === undefined ? editor.state.selection : { from: position, to: position }
      editor.view.dispatch(
        editor.state.tr.setMeta(imageAnchorKey, { from: anchor.from, to: anchor.to }),
      )
    }
    setImageProgress(`图片正在上传 · 1/${files.length}`)
    const timeout = window.setTimeout(() => job.controller.abort(), 60_000)
    try {
      const images: { src: string; alt: string }[] = []
      for (const [index, file] of files.entries()) {
        setImageProgress(`图片正在上传 · ${index + 1}/${files.length}`)
        images.push({
          src: await uploadInlineImage(file, job.controller.signal),
          alt: imageDescription(file),
        })
      }
      if (imageJob.current !== job || job.draftId !== draftRef.current.id || editor.isDestroyed)
        return
      const anchor = kind === 'visual' ? imageAnchorKey.getState(editor.state) : job.anchor
      if (!anchor) throw new Error('上传时插入位置的文字已被修改，请重新选择位置后插入图片。')
      if (kind === 'visual') {
        editor.view.dispatch(editor.state.tr.setMeta(imageAnchorKey, null))
        editor
          .chain()
          .insertContentAt(
            anchor,
            images.map((attrs) => ({ type: 'image', attrs })),
          )
          .run()
      } else {
        const content = draftRef.current.content
        const before = content.slice(0, anchor.from),
          after = content.slice(anchor.to)
        const inserted = `${before && !before.endsWith('\n\n') ? '\n\n' : ''}${images.map((image) => `![${image.alt}](${image.src})`).join('\n\n')}${after && !after.startsWith('\n\n') ? '\n\n' : ''}`
        const value = {
          ...draftRef.current,
          content: before + inserted + after,
          updatedAt: new Date().toISOString(),
        }
        draftRef.current = value
        setDraft(value)
        requestAnimationFrame(() => {
          if (imageJob.current && imageJob.current !== job) return
          sourceRef.current?.focus()
          sourceRef.current?.setSelectionRange(
            before.length + inserted.length,
            before.length + inserted.length,
          )
        })
      }
      notify(`已插入 ${images.length} 张图片`)
    } catch (reason) {
      if (imageJob.current === job)
        setImageError(
          job.controller.signal.aborted
            ? '图片上传超时，请检查网络后重新插入。'
            : reason instanceof Error
              ? reason.message
              : '图片上传失败，请重试。',
        )
    } finally {
      window.clearTimeout(timeout)
      if (imageJob.current === job) {
        imageJob.current = null
        setImageProgress('')
        if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(imageAnchorKey, null))
      }
    }
  }
  insertImagesRef.current = (files, kind, position) => {
    void insertImages(files, kind, position)
  }
  const cancelCoverUpload = (restoreFocus = false) => {
    coverRequest.current += 1
    coverRestoreFocus.current = restoreFocus
    setCoverBusy(false)
    setCoverError('')
    setCoverEditing(null)
  }
  const closePublish = () => {
    if (savingRef.current) return
    cancelCoverUpload()
    setPublishing(false)
  }
  const chooseCover = (image: string) => {
    cancelCoverUpload()
    updateDraft({ image, coverOriginal: undefined, coverCrop: undefined })
  }
  const adjustCover = () => {
    cancelCoverUpload()
    const current = draftRef.current
    setCoverEditing({
      source: current.coverOriginal || current.image,
      draftId: current.id,
      initialCrop: current.coverCrop,
    })
  }
  const applyCoverCrop = async (crop: CoverCrop) => {
    if (!coverEditing || coverBusy) return
    const selection = coverEditing
    const request = ++coverRequest.current
    setCoverBusy(true)
    setCoverError('')
    try {
      const image = await cropCoverImage(selection.source, crop)
      if (request !== coverRequest.current || selection.draftId !== draftRef.current.id) return
      const value = {
        ...draftRef.current,
        image,
        coverOriginal: selection.source,
        coverCrop: crop,
        updatedAt: new Date().toISOString(),
      }
      if (!persist(value)) {
        setCoverError('浏览器空间不足，原封面已保留。请清理不需要的草稿后重试。')
        return
      }
      setDraft(value)
      coverRestoreFocus.current = true
      setCoverEditing(null)
    } catch (error) {
      if (request === coverRequest.current && selection.draftId === draftRef.current.id)
        setCoverError(error instanceof Error ? error.message : '封面未能生成，请重试。')
    } finally {
      if (request === coverRequest.current) setCoverBusy(false)
    }
  }
  const uploadCover = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const request = ++coverRequest.current
    const draftId = draftRef.current.id
    setCoverBusy(true)
    setCoverError('')
    try {
      const image = await prepareCoverImage(file)
      if (request !== coverRequest.current || draftId !== draftRef.current.id) return
      setCoverEditing({ source: image, draftId })
    } catch (error) {
      if (request === coverRequest.current && draftId === draftRef.current.id) {
        setCoverError(error instanceof Error ? error.message : '图片未能处理，请重新选择')
      }
    } finally {
      if (request === coverRequest.current) setCoverBusy(false)
    }
  }
  const newDraft = () => {
    cancelImageUpload()
    cancelCoverUpload()
    const value = blankDraft()
    setDraft(value)
    editor?.commands.setContent('', { emitUpdate: false })
    setMode('visual')
    setDraftsOpen(false)
    persist(value)
    navigate('/write', { replace: true })
    requestAnimationFrame(() => titleRef.current?.focus())
  }
  const copyAsNewDraft = () => {
    cancelImageUpload()
    cancelCoverUpload()
    const original = draftRef.current
    persist(original)
    const value = {
      ...blankDraft(),
      title: original.title,
      content: original.content,
      excerpt: original.excerpt,
      category: original.category,
      date: original.date,
      image: original.image,
      coverOriginal: original.coverOriginal,
      coverCrop: original.coverCrop,
      visibility: original.visibility,
    }
    if (!persist(value)) {
      notify('本机空间不足，请先导出 Markdown 备份再另存。')
      return
    }
    setDraft(value)
    setPublishing(false)
    setSaveError('')
    setServerSaved(false)
    navigate('/write', { replace: true })
    notify('已另存为新的本机草稿，原文章保持原样')
  }
  const openDrafts = () => {
    const local = getDrafts()
    const localIds = new Set(local.map((p) => p.id))
    localDraftIds.current = localIds
    setDraftList([
      ...local,
      ...posts
        .filter((post) => !post.published && !localIds.has(post.id))
        .map((post) => ({ ...post, updatedAt: `${post.date}T12:00:00` })),
    ])
    setDraftsOpen(true)
  }
  const exportMarkdown = () => {
    const imageOrigin = draft.visibility === 'private' ? location.origin : publicOrigin
    const portable = draft.content.replace(
      /((?:!\[[^\n]*?\]\([ \t]*<?|^ {0,3}\[[^\n]+?\]:[ \t]*<?))((?:https?:\/\/[^/\s<>]+|\/\/[^/\s<>]+)?\/media\/[a-f0-9]{48}\.webp(?:[?#][^\s<>()]*)?)(?=[ \t>)]|$)/gim,
      (match, prefix: string, source: string) => {
        const path = postMediaPath(source, publicOrigin)
        return path.startsWith('/media/') ? prefix + imageOrigin + path : match
      },
    )
    const content = `# ${draft.title || '未命名的文字'}\n\n${portable}\n`
    const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${(draft.title || '未命名的文字').replace(/[<>:"/\\|?*]/g, '-')}.md`
    a.click()
    URL.revokeObjectURL(url)
    notify('Markdown 已导出')
  }
  const importMarkdown = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 2 * 1024 * 1024) {
      notify('请选择小于 2 MB 的 Markdown 文件')
      e.target.value = ''
      return
    }
    try {
      const raw = await file.text()
      cancelImageUpload()
      cancelCoverUpload()
      const titleMatch = raw.match(/^#\s+(.+)\r?\n/)
      const value = {
        ...blankDraft(),
        title: titleMatch?.[1] || file.name.replace(/\.(md|markdown|txt)$/i, ''),
        content: titleMatch ? raw.slice(titleMatch[0].length).trimStart() : raw,
      }
      setDraft(value)
      editor?.commands.setContent(value.content, { contentType: 'markdown', emitUpdate: false })
      setMode('visual')
      setDraftsOpen(false)
      persist(value)
      notify('已导入为一篇新草稿')
    } catch {
      notify('文件未能读取，请重新选择')
    }
    e.target.value = ''
  }
  const saveDraft = async () => {
    if (savingRef.current || imageJob.current) return
    const snapshot = draftRef.current
    if (snapshot.legacyConflict) {
      setSaveError(legacyConflictMessage)
      notify(legacyConflictMessage)
      return
    }
    if (snapshot.published) return
    persist(snapshot)
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const post = await savePost(snapshot)
      setDraft((current) => ({ ...current, revision: post.revision }))
      setServerSaved(true)
      notify('草稿已保存到服务器，仅自己可见')
    } catch (reason) {
      if (reason instanceof LegacyPostConflictError)
        setDraft((current) => ({ ...current, legacyConflict: true }))
      const message =
        reason instanceof Error ? reason.message : '草稿暂未同步到服务器，本机内容仍保留。'
      setSaveError(message)
      notify(message)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const publish = async () => {
    if (coverBusy || coverEditing || savingRef.current || imageJob.current) return
    if (draft.legacyConflict) {
      setSaveError(legacyConflictMessage)
      notify(legacyConflictMessage)
      return
    }
    if (!draft.title.trim()) {
      notify('先给这篇文字起个名字吧')
      setPublishing(false)
      titleRef.current?.focus()
      return
    }
    if (!draft.content.trim()) {
      notify('再写一点正文，就可以发布了')
      setPublishing(false)
      return
    }
    let generatedExcerpt = draft.content.replace(/[#*>`\[\]\n]/g, '').slice(0, 90)
    if (!draft.excerpt.trim() && editor?.markdown) {
      try {
        const document = editor.schema.nodeFromJSON(editor.markdown.parse(draft.content))
        generatedExcerpt = document.textBetween(0, document.content.size, ' ').slice(0, 90)
      } catch {
        // Keep publication available if optional excerpt generation cannot parse a block.
      }
    }
    const post = {
      ...draft,
      title: draft.title.trim(),
      excerpt: draft.excerpt.trim() || generatedExcerpt,
      published: true,
      visibility: draft.visibility ?? 'public',
    }
    persist(draft)
    savingRef.current = true
    setSaving(true)
    setSaveError('')
    try {
      const saved = await savePost(post)
      persist({ ...saved, updatedAt: new Date().toISOString() })
      setPublishing(false)
      notify(
        saved.visibility === 'private'
          ? '文章已保存，仅自己可见'
          : '文字已发布，公开博客已同步更新',
      )
      navigate(`/post/${post.id}`)
    } catch (reason) {
      if (reason instanceof LegacyPostConflictError)
        setDraft((current) => ({ ...current, legacyConflict: true }))
      const message =
        reason instanceof Error ? reason.message : '发布未成功，本机内容仍保留，请稍后重试。'
      setSaveError(message)
      notify(message)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }
  const applyLink = (event: React.FormEvent) => {
    event.preventDefault()
    if (!/^(https?:\/\/|mailto:)/i.test(linkValue)) {
      notify('请输入以 https://、http:// 或 mailto: 开头的链接')
      return
    }
    editor?.chain().focus().extendMarkRange('link').setLink({ href: linkValue }).run()
    setLinkOpen(false)
    setLinkValue('')
  }
  const selectBlock = (kind: SlashCommand) => {
    if (!editor) return
    const from = editor.state.selection.$from.start()
    const chain = editor
      .chain()
      .focus()
      .deleteRange({ from, to: from + 1 })
    if (kind === 'heading') chain.toggleHeading({ level: 2 }).run()
    if (kind === 'bullet') chain.toggleBulletList().run()
    if (kind === 'quote') chain.toggleBlockquote().run()
    if (kind === 'code') chain.toggleCodeBlock().run()
    if (kind === 'toc')
      chain.insertContent([{ type: 'tableOfContents' }, { type: 'paragraph' }]).run()
    setSlashMenu(null)
  }
  blockCommand.current = selectBlock
  const wordCount = draft.content.replace(/[#*`>\[\]\n\s-]/g, '').length
  const deletionPost = posts.find((post) => post.id === draft.id) || draft
  const privateArticle = draft.visibility === 'private'
  return (
    <main className={`editor-page ${focus ? 'is-focused' : ''}`} id="main">
      <header className="editor-header">
        <div className="editor-header-left">
          <Link to="/" className="icon-button" aria-label="返回博客">
            <ArrowLeft size={19} />
          </Link>
          <Link to="/" className="editor-brand">
            <RippleMark />
            <span>涟漪</span>
          </Link>
          <span className="editor-breadcrumb">/</span>
          <span className="editor-space-label">写作空间</span>
        </div>
        <div className="editor-saved">
          <CloudCheck size={16} />
          <span>
            {storageError
              ? '本机空间不足，请导出备份'
              : saving
                ? '正在同步到服务器…'
                : serverSaved
                  ? '草稿已同步，新的修改保留在本机'
                  : '修改自动保留在本机'}
          </span>
        </div>
        <div className="editor-header-right">
          <button
            className="icon-button delete-article"
            disabled={saving}
            onClick={() => setDeleting(true)}
            aria-label={deletionPost.published ? '删除文章' : '删除草稿'}
            title={deletionPost.published ? '删除文章' : '删除草稿'}
          >
            <Trash2 size={16} />
          </button>
          <button
            className="button text-button draft-button"
            disabled={saving}
            onClick={openDrafts}
          >
            <FolderOpen size={16} />
            <span>草稿箱</span>
          </button>
          {!draft.published && (
            <button
              className="button text-button save-server-draft"
              disabled={saving || imageBusy}
              onClick={() => void saveDraft()}
            >
              保存草稿
            </button>
          )}
          <button
            className="button button-dark publish-button"
            disabled={saving || imageBusy}
            onClick={() => {
              setSaveError('')
              setPublishing(true)
            }}
          >
            {draft.published ? '更新文章' : '发布文章'}
            <ArrowUpRight size={16} />
          </button>
        </div>
      </header>
      <div className="editor-controls">
        <div className="editor-mode-tabs" aria-label="编辑模式">
          <button
            className={mode === 'visual' ? 'active' : ''}
            disabled={imageBusy}
            onClick={() => changeMode('visual')}
            aria-pressed={mode === 'visual'}
          >
            <Feather size={14} />
            <span>即时排版</span>
          </button>
          <button
            className={mode === 'source' ? 'active' : ''}
            disabled={imageBusy}
            onClick={() => changeMode('source')}
            aria-pressed={mode === 'source'}
          >
            <Code2 size={15} />
            <span>Markdown</span>
          </button>
          <button
            className={mode === 'preview' ? 'active' : ''}
            disabled={imageBusy}
            onClick={() => changeMode('preview')}
            aria-pressed={mode === 'preview'}
          >
            <Eye size={15} />
            <span>预览</span>
          </button>
        </div>
        <div className="editor-utilities">
          <button
            className="icon-button"
            disabled={saving}
            onClick={() => fileRef.current?.click()}
            aria-label="导入 Markdown"
            title="导入 Markdown"
          >
            <Upload size={16} />
          </button>
          <button
            className="icon-button"
            onClick={exportMarkdown}
            disabled={imageBusy}
            aria-label="导出 Markdown"
            title="导出 Markdown"
          >
            <Download size={16} />
          </button>
          <span />
          <button
            className="icon-button"
            onClick={() => setFocus(!focus)}
            aria-label={focus ? '退出专注模式' : '进入专注模式'}
            title="专注模式"
          >
            {focus ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        </div>
      </div>
      <div className="writing-paper">
        {draft.legacyConflict && (
          <div className="legacy-draft-conflict" role="alert">
            <p>{legacyConflictMessage}</p>
            <div>
              <button className="text-button" onClick={exportMarkdown}>
                <Download size={14} />
                导出当前内容
              </button>
              <button className="button button-outline" onClick={copyAsNewDraft}>
                另存为新草稿
                <Plus size={14} />
              </button>
            </div>
          </div>
        )}
        <div className="paper-eyebrow">
          <span>
            <span className="draft-dot" />
            {draft.published ? 'A STORY, STILL GROWING' : 'A NEW STORY BEGINS'}
          </span>
          <span>{dateLabel(draft.date)}</span>
        </div>
        {mode === 'preview' ? (
          <>
            <h1 className="preview-title">{draft.title || '未命名的文字'}</h1>
            {draft.excerpt && <p className="preview-excerpt">{draft.excerpt}</p>}
          </>
        ) : (
          <>
            <textarea
              className="title-input"
              ref={titleRef}
              rows={1}
              value={draft.title}
              onChange={(e) => updateDraft({ title: e.target.value.replaceAll('\n', '') })}
              placeholder="给思绪一个名字…"
              aria-label="文章标题"
              maxLength={120}
            />
            <input
              className="excerpt-input"
              value={draft.excerpt}
              onChange={(e) => updateDraft({ excerpt: e.target.value })}
              placeholder="写一句引言，或者让故事直接开始。"
              aria-label="文章摘要"
              maxLength={220}
            />
          </>
        )}
        <div className="paper-meta">
          <span className="small-author-avatar">R</span>
          <span>Ripple</span>
          <span className="meta-dot">·</span>
          <label className="editor-category">
            <select
              aria-label="文章分类"
              value={draft.category}
              onChange={(e) => updateDraft({ category: e.target.value as Draft['category'] })}
            >
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <ChevronDown size={12} />
          </label>
          <span className="paper-meta-right">
            {deletionPost.published
              ? deletionPost.visibility === 'private'
                ? '仅自己可见 · 正在编辑'
                : '已发布 · 正在编辑'
              : '仅自己可见的草稿'}
          </span>
        </div>
        <div className="paper-rule" />
        {mode === 'visual' && editor && (
          <div className="format-toolbar" role="toolbar" aria-label="文字格式">
            <button
              aria-label="二级标题"
              title="二级标题 · 输入 ## 空格"
              className={state?.heading ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <Heading2 size={18} />
            </button>
            <span />
            <button
              aria-label="加粗"
              title="加粗 Ctrl+B"
              className={state?.bold ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <Bold size={16} />
            </button>
            <button
              aria-label="斜体"
              title="斜体 Ctrl+I"
              className={state?.italic ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <Italic size={16} />
            </button>
            <button
              aria-label="插入链接"
              title="插入链接"
              className={state?.link ? 'active' : ''}
              onClick={() => {
                setLinkValue(editor.getAttributes('link').href || '')
                setLinkOpen(true)
              }}
            >
              <Link2 size={16} />
            </button>
            <button
              aria-label="插入图片"
              title="插入图片 · 也可以直接粘贴或拖入"
              disabled={imageBusy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => imageFileRef.current?.click()}
            >
              <ImagePlus size={17} />
            </button>
            <span />
            <button
              aria-label="无序列表"
              title="无序列表 · 输入 - 空格"
              className={state?.bullet ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleBulletList().run()}
            >
              <List size={17} />
            </button>
            <button
              aria-label="有序列表"
              title="有序列表"
              className={state?.ordered ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered size={17} />
            </button>
            <button
              aria-label="引用"
              title="引用 · 输入 > 空格"
              className={state?.quote ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
            >
              <Quote size={16} />
            </button>
            <button
              aria-label="代码块"
              title="代码块"
              className={state?.code ? 'active' : ''}
              onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            >
              <Code2 size={17} />
            </button>
            <span />
            <button
              aria-label="撤销"
              title="撤销 Ctrl+Z"
              onClick={() => editor.chain().focus().undo().run()}
            >
              <Undo2 size={16} />
            </button>
            <button
              aria-label="重做"
              title="重做 Ctrl+Shift+Z"
              onClick={() => editor.chain().focus().redo().run()}
            >
              <Redo2 size={16} />
            </button>
            <span />
            <TextAlignmentControls
              value={state?.textAlignment ?? null}
              disabled={!state?.textAlignmentAvailable}
              onChange={changeTextAlignment}
            />
          </div>
        )}
        {mode === 'visual' && state?.imageSelected && (
          <div className="selected-image-tools" onMouseDown={(event) => event.preventDefault()}>
            <span>图片对齐</span>
            <ImageAlignmentControls value={state.imageAlignment} onChange={changeImageAlignment} />
            <button
              className="selected-image-preview"
              onClick={() => {
                const selection = editor?.state.selection
                if (!(selection instanceof NodeSelection) || selection.node.type.name !== 'image')
                  return
                imageReturnFocus.current = editor!.view.dom
                imageSelectionToRestore.current = selection.from
                setImageToView({
                  src: postMediaPath(selection.node.attrs.src, publicOrigin),
                  alt: selection.node.attrs.alt || '正文图片',
                })
              }}
            >
              <Maximize2 size={14} />
              查看大图
            </button>
          </div>
        )}
        {mode === 'source' && (
          <div className="source-image-toolbar">
            <button
              className="button text-button"
              aria-label="插入图片"
              disabled={imageBusy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => imageFileRef.current?.click()}
            >
              <ImagePlus size={16} />
              插入图片
            </button>
            <span>也可以粘贴截图，或将图片拖到正文</span>
          </div>
        )}
        {imageBusy && (
          <div className="inline-image-status" role="status" aria-live="polite">
            <CloudCheck size={16} />
            <span>{imageProgress}</span>
            <button onClick={cancelImageUpload}>取消上传</button>
          </div>
        )}
        {imageError && (
          <div className="inline-image-error" role="alert">
            <span>{imageError}</span>
            <button onClick={() => imageFileRef.current?.click()}>重新选图</button>
            <button aria-label="关闭图片提示" onClick={() => setImageError('')}>
              <X size={14} />
            </button>
          </div>
        )}
        {mode === 'visual' && <EditorContent editor={editor} />}
        {mode === 'source' && (
          <textarea
            ref={sourceRef}
            className="markdown-source"
            aria-label="Markdown 源码"
            value={draft.content}
            onChange={(e) => updateDraft({ content: e.target.value })}
            onPaste={(event) => {
              const files = transferredImageFiles(event.clipboardData)
              if (!files.length) return
              event.preventDefault()
              void insertImages(files, 'source')
            }}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('Files')) event.preventDefault()
            }}
            onDrop={(event) => {
              const files = transferredImageFiles(event.dataTransfer)
              if (!files.length) return
              event.preventDefault()
              const position = sourceDropPosition(event.currentTarget, event.clientX, event.clientY)
              event.currentTarget.setSelectionRange(position, position)
              void insertImages(files, 'source')
            }}
            placeholder="## 从一个想法开始\n\n在这里，自由地写下你的 Markdown…"
            spellCheck={false}
          />
        )}
        {mode === 'preview' && (
          <article className="prose editor-preview">
            <Markdown content={draft.content} />
            {!draft.content && (
              <p className="preview-empty">还没有落下的文字，正等待你的第一个想法。</p>
            )}
          </article>
        )}
        {!draft.content && mode === 'visual' && (
          <div className="writing-hint">
            <span className="hint-spark">✳</span>
            <p>
              不必完整，不必完美。
              <br />
              <span>
                试试用 <kbd>#</kbd> 空格开始一个标题，或输入 <kbd>/</kbd> 唤起灵感。
              </span>
            </p>
          </div>
        )}
        <div className="paper-end">
          <RippleMark />
        </div>
      </div>
      <footer className="editor-statusbar">
        <span className={storageError ? 'save-error' : ''}>
          <span className="save-status-dot" />
          {storageError ? '本机保存失败，请导出备份' : '修改已保留在本机'}
          <kbd>Ctrl S</kbd>
        </span>
        <div>
          <span>{wordCount} 字</span>
          <span className="statusbar-divider" />
          <span>约 {readMinutes(draft.content)} 分钟阅读</span>
          <button onClick={() => setHelp(true)}>
            <HelpCircle size={14} />
            Markdown 小抄
          </button>
        </div>
        <button className="focus-status-button" onClick={() => setFocus(!focus)}>
          {focus ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          <span>{focus ? '退出专注 · Esc' : '专注写作'}</span>
        </button>
      </footer>
      <input
        ref={imageFileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
        multiple
        className="sr-only"
        aria-label="选择正文图片"
        onChange={(event) => {
          const files = Array.from(event.target.files || [])
          event.target.value = ''
          void insertImages(files, mode === 'source' ? 'source' : 'visual')
        }}
      />
      <ImageLightbox
        image={imageToView}
        onClose={closeEditorImage}
        returnFocus={imageReturnFocus.current}
        alignment={
          state?.imageSelected
            ? { value: state.imageAlignment, onChange: changeImageAlignment }
            : undefined
        }
      />
      <input
        ref={fileRef}
        type="file"
        accept=".md,.markdown,.txt,text/markdown,text/plain"
        className="sr-only"
        aria-label="选择 Markdown 文件"
        onChange={(e) => void importMarkdown(e)}
      />
      {slashMenu && mode === 'visual' && (
        <div
          className="slash-menu"
          role="menu"
          aria-label="插入内容"
          aria-activedescendant={`slash-${activeSlash}`}
          style={slashMenu}
        >
          <small>
            插入一点灵感 <span>↑ ↓ 选择 · ↵ 插入</span>
          </small>
          {(
            [
              { id: 'heading', icon: Heading2, name: '标题', hint: '让思路有层次' },
              { id: 'bullet', icon: List, name: '列表', hint: '一件一件慢慢写' },
              { id: 'quote', icon: Quote, name: '引用', hint: '值得记住的话' },
              { id: 'code', icon: Code2, name: '代码块', hint: '代码也可以是诗' },
              { id: 'toc', icon: ListTree, name: '目录', hint: '跟随标题，自动整理' },
            ] as const
          ).map((item, index) => (
            <button
              key={item.id}
              id={`slash-${index}`}
              className={activeSlash === index ? 'active' : ''}
              role="menuitem"
              onMouseEnter={() => setActiveSlash(index)}
              onClick={() => selectBlock(item.id)}
            >
              <item.icon size={18} />
              <span>
                {item.name}
                <small>{item.hint}</small>
              </span>
            </button>
          ))}
        </div>
      )}
      {draftsOpen && (
        <Modal label="草稿箱" onClose={() => setDraftsOpen(false)} className="drafts-modal">
          <div className="modal-heading">
            <div>
              <span className="eyebrow">YOUR LITTLE GARDEN</span>
              <h2>未完待续的想法</h2>
            </div>
            <button
              className="icon-button"
              onClick={() => setDraftsOpen(false)}
              aria-label="关闭草稿箱"
            >
              <X size={20} />
            </button>
          </div>
          <button className="new-draft-button" onClick={newDraft}>
            <Plus size={18} />
            开始一篇新的文字
            <ArrowUpRight size={17} />
          </button>
          <div className="draft-list">
            {draftList.map((d) => (
              <div className="draft-row" key={d.id}>
                <button
                  className="draft-row-main"
                  onClick={() => {
                    setDraftsOpen(false)
                    navigate(`/write/${d.id}`)
                  }}
                >
                  <FileText size={20} />
                  <span>
                    <strong>{d.title || '未命名的文字'}</strong>
                    <small>
                      {new Date(d.updatedAt).toLocaleDateString('zh-CN')} · {d.content.length} 字
                      {d.published
                        ? d.visibility === 'private'
                          ? ' · 仅自己可见'
                          : ' · 已发布'
                        : ''}
                    </small>
                  </span>
                  {draft.id === d.id && <span className="current-draft">当前</span>}
                </button>
                {localDraftIds.current.has(d.id) && (
                  <button
                    className="icon-button delete-draft"
                    aria-label={`移除本地备份 ${d.title || '未命名的文字'}`}
                    title="仅移除本机备份；删除文章请进入编辑页"
                    onClick={() => {
                      try {
                        const updated = getDrafts().filter((v) => v.id !== d.id)
                        localStorage.setItem(DRAFTS_KEY, JSON.stringify(updated))
                        const ids = new Set(updated.map((post) => post.id))
                        localDraftIds.current = ids
                        setDraftList([
                          ...updated,
                          ...posts
                            .filter((post) => !post.published && !ids.has(post.id))
                            .map((post) => ({ ...post, updatedAt: `${post.date}T12:00:00` })),
                        ])
                        notify(
                          d.id === draft.id
                            ? '备份已移除，当前打开的内容仍可继续编辑'
                            : '本机备份已移除，服务器文章仍保留',
                        )
                      } catch {
                        notify('暂时无法删除草稿')
                      }
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <p className="drafts-note">
            自动保留本机修改；点击「保存草稿」可同步到服务器，仍仅自己可见。已发布文章需主动更新。
          </p>
        </Modal>
      )}
      {publishing && (
        <Modal label="发布文章" onClose={closePublish} className="publish-modal">
          <fieldset disabled={saving} className="publish-fields">
            <div className="modal-heading">
              <div>
                <span className="eyebrow">LET YOUR WORDS RIPPLE</span>
                <h2>{draft.published ? '让故事继续生长' : '让文字，泛起涟漪'}</h2>
              </div>
              <button className="icon-button" onClick={closePublish} aria-label="关闭发布窗口">
                <X size={20} />
              </button>
            </div>
            <p className="publish-intro">{draft.title || '先给这篇文字起个名字吧'}</p>
            <div className="publish-options">
              <label className="form-label">
                文章分类
                <select
                  value={draft.category}
                  onChange={(e) => updateDraft({ category: e.target.value as Draft['category'] })}
                >
                  {categories.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label className="form-label">
                可见范围
                <select
                  value={draft.visibility ?? 'public'}
                  onChange={(e) =>
                    updateDraft({ visibility: e.target.value === 'private' ? 'private' : 'public' })
                  }
                >
                  <option value="public">公开</option>
                  <option value="private">仅自己可见</option>
                </select>
              </label>
            </div>
            <label className="form-label">
              一句话简介
              <textarea
                value={draft.excerpt}
                onChange={(e) => updateDraft({ excerpt: e.target.value })}
                placeholder="留空时，会从正文中截取。"
                rows={3}
                maxLength={220}
              />
            </label>
            <fieldset className="cover-picker">
              <legend>选一幅封面</legend>
              <input
                ref={coverFileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                aria-label="选择封面图片"
                onChange={uploadCover}
                hidden
              />
              {coverEditing ? (
                <div ref={cropEditorRef}>
                  <CoverCropEditor
                    source={coverEditing.source}
                    initialCrop={coverEditing.initialCrop}
                    busy={coverBusy}
                    error={coverError}
                    onCancel={() => cancelCoverUpload(true)}
                    onApply={(crop) => void applyCoverCrop(crop)}
                  />
                </div>
              ) : draft.image.startsWith('data:image/') ? (
                <div className="custom-cover">
                  <div className={`custom-cover-preview${draft.coverCrop ? ' is-framed' : ''}`}>
                    <img src={draft.image} alt="自选封面预览" />
                    <span>
                      <Check size={12} /> 自选封面
                    </span>
                  </div>
                  <div className="custom-cover-actions">
                    <span>把喜欢的风景，放在文字前面</span>
                    <button ref={coverActionRef} type="button" onClick={adjustCover}>
                      <Crop size={13} />
                      调整取景
                    </button>
                    <button type="button" onClick={() => coverFileRef.current?.click()}>
                      <Upload size={13} />
                      替换图片
                    </button>
                    <button type="button" onClick={() => chooseCover('')} aria-label="移除封面">
                      <Trash2 size={13} />
                      移除
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  ref={coverActionRef}
                  type="button"
                  className="cover-upload"
                  onClick={() => coverFileRef.current?.click()}
                >
                  <span className="cover-upload-icon">
                    <Upload size={20} strokeWidth={1.4} />
                  </span>
                  <span>
                    <strong>上传自己的图片</strong>
                    <small>给这篇文字，一幅属于你的风景</small>
                  </span>
                  <Plus size={17} />
                </button>
              )}
              <p className="cover-upload-hint">
                JPG、PNG、WebP、AVIF、GIF · 最大 15 MB，上传后可拖动、缩放选择取景
              </p>
              {coverBusy && (
                <p className="cover-upload-status" role="status">
                  正在优化图片，稍等片刻…
                </p>
              )}
              {coverError && !coverEditing && (
                <p className="cover-upload-error" role="alert">
                  {coverError}
                </p>
              )}
              <div className="cover-presets">
                {[
                  { value: '', name: '纯色' },
                  { value: '/images/forest.jpg', name: '林间' },
                  { value: '/images/mist.jpg', name: '山雾' },
                  { value: '/images/light.jpg', name: '晨光' },
                  { value: '/images/mountain.jpg', name: '山野' },
                ].map((cover) => (
                  <label key={cover.name} className={draft.image === cover.value ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="cover"
                      value={cover.value}
                      checked={draft.image === cover.value}
                      onChange={() => chooseCover(cover.value)}
                    />
                    {cover.value ? (
                      <img src={cover.value} alt="" />
                    ) : (
                      <div>
                        <RippleMark />
                      </div>
                    )}
                    <span>{cover.name}</span>
                    {draft.image === cover.value && <Check className="cover-check" size={14} />}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="publish-note">
              {privateArticle ? <LockKeyhole size={17} /> : <CloudCheck size={17} />}
              <p aria-live="polite">
                {privateArticle
                  ? '保存后，登录后台即可阅读和编辑。公开博客和分享链接将无法访问。'
                  : '发布后会出现在公开博客，所有访客都可以阅读。'}
              </p>
            </div>
            {saveError && (
              <div className="publish-save-error" role="alert">
                <p>{saveError}</p>
                {draft.legacyConflict && (
                  <button className="text-button" onClick={copyAsNewDraft}>
                    另存为新草稿
                    <Plus size={14} />
                  </button>
                )}
              </div>
            )}
            <div className="publish-footer">
              <button
                className="button button-dark publish-confirm"
                onClick={() => void publish()}
                disabled={coverBusy || !!coverEditing || saving || imageBusy}
              >
                {saving
                  ? '正在保存到服务器…'
                  : coverBusy
                    ? '正在准备封面…'
                    : coverEditing
                      ? '请先确认封面取景'
                      : draft.published
                        ? '保存并更新文章'
                        : '发布到博客'}
                <ArrowUpRight size={17} />
              </button>
            </div>
          </fieldset>
        </Modal>
      )}
      {deleting && (
        <DeletePostDialog
          post={deletionPost}
          onClose={() => setDeleting(false)}
          onDeleted={() => navigate('/', { replace: true })}
        />
      )}
      {linkOpen && (
        <Modal label="插入链接" onClose={() => setLinkOpen(false)} className="link-modal">
          <form onSubmit={applyLink}>
            <div className="modal-heading">
              <h2>连接一个想法</h2>
              <button
                type="button"
                className="icon-button"
                onClick={() => setLinkOpen(false)}
                aria-label="关闭链接窗口"
              >
                <X size={18} />
              </button>
            </div>
            <label className="form-label">
              链接地址
              <input
                autoFocus
                value={linkValue}
                onChange={(e) => setLinkValue(e.target.value)}
                placeholder="https://"
                required
              />
            </label>
            <button className="button button-dark" type="submit">
              插入链接
              <ArrowUpRight size={15} />
            </button>
          </form>
        </Modal>
      )}
      {help && (
        <Modal label="Markdown 小抄" onClose={() => setHelp(false)} className="help-modal">
          <div className="modal-heading">
            <div>
              <span className="eyebrow">A LITTLE CHEAT SHEET</span>
              <h2>让文字，自然成形</h2>
            </div>
            <button
              className="icon-button"
              onClick={() => setHelp(false)}
              aria-label="关闭 Markdown 小抄"
            >
              <X size={20} />
            </button>
          </div>
          <p>在即时排版模式输入这些符号，再按空格。</p>
          <div className="markdown-cheats">
            {[
              ['# 标题', '一级标题'],
              ['## 标题', '二级标题'],
              ['**文字**', '加粗文字'],
              ['*文字*', '斜体文字'],
              ['- 列表', '无序列表'],
              ['1. 列表', '有序列表'],
              ['> 引用', '引用段落'],
              ['```', '代码块'],
              ['[文字](https://…)', '插入链接'],
              ['![说明](图片地址)', '插入图片，也可粘贴截图或拖入图片'],
              ['- [ ] 待办', '任务列表'],
              ['[TOC]', '独占一段，自动生成可跳转目录'],
            ].map(([syntax, label]) => (
              <div key={syntax}>
                <code>{syntax}</code>
                <span>{label}</span>
              </div>
            ))}
          </div>
          <p className="help-footnote">
            Ctrl / ⌘ + B 加粗，Ctrl / ⌘ + I 斜体。
            <br />
            随时切换 Markdown 源码，表格与图片也能自由书写。
            <br />
            输入 [TOC] 后按回车，或输入 / 选择目录。
          </p>
        </Modal>
      )}
    </main>
  )
}

export default function EditorPage() {
  const { id } = useParams()
  return <EditorWorkspace key={id || 'new'} postId={id} />
}
