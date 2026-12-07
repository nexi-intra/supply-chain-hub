import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Plus, X, ArrowUp, ArrowDown, Image as ImageIcon, Timer,
  ClockCounterClockwise, ArrowCounterClockwise, ArrowClockwise, FileDoc, FilePdf, Upload, Trash, Eye, Buildings, FloppyDisk, CircleNotch, ChatCircleText,
} from '@phosphor-icons/react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { fileStorage, type StoredFile } from '@/lib/fileStorage'
import { rotateGuideImage } from '@/lib/rotateGuideImage'
import type { RegisteredTeam } from '@/lib/electronRegistryBridge'
import { useUnsavedChanges } from '@/hooks/useUnsavedChanges'
import type { Guide, GuideSection, GuideVersionEntry, GuideDraft } from '@/lib/guideTypes'
import {
  REVIEW_INTERVAL_CHOICES, reviewIntervalLabel, newId, migrateGuide, computeNextReviewAt, guidePlainText,
  dateStringToTimestamp, timestampToDateString, todayDateString,
} from '@/lib/guideTypes'
import { detectLanguage, type GuideLanguage } from '@/lib/translator'
import { bumpVersion, getVersionHistory, saveDraft, getDraft, deleteDraft } from '@/lib/guideStore'
import { trackPendingWrite } from '@/lib/pendingWrites'
import type { GuideImportDraft } from '@/lib/docxImporter'
import { wordPdfErrorMessage } from '@/lib/wordPdfErrors'
import { useLibraryLanguage } from '@/contexts/LibraryContext'
import { GuideViewer, downloadBlob } from '@/components/GuideViewer'
import { DatePickerField } from '@/components/DatePickerField'
import { GuideStepEditor, type GuideLinkOption } from '@/components/GuideStepEditor'
import { prepareSectionHeading, prepareStepContent, type GuideRichContent } from '@/lib/guideRichText'
import { collectGuideLinks, resolveGuideLink, type GuideLinkEntry } from '@/lib/guideLinks'
import { GUIDE_RICH_TEXT_LABELS } from '@/lib/guideRichTextLabels'
import type { GuideFeedback } from '@/lib/guideFeedback'
import { GuideFeedbackPanel } from '@/components/GuideFeedbackPanel'

interface GuideEditorProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /**
   * Gemmer guiden. `draft` er editorens indhold som kladde: den, der gemmer, sletter kladden når
   * guiden er gemt og beholder den, hvis gemningen fejler. Returnerer false for at holde editoren åben.
   */
  onSave: (guide: Guide, changeNote: string | undefined, draft: GuideDraft) => void | boolean | Promise<void | boolean>
  /** Gemmer (draft) eller sletter (null) kladden for guideId i baggrunden og viser det med det samme. */
  onDraftChange?: (guideId: string, draft: GuideDraft | null) => void
  editGuide?: Guide
  categories: string[]
  /** Opretter en ny kategori i det delte kategorisæt og returnerer om det lykkedes. */
  onCreateCategory?: (category: string) => boolean
  /** Forudsætter en ny guide med indhold parset fra et importeret Word-dokument. */
  importDraft?: GuideImportDraft | null
  /** Genoptager en gemt kladde - beholder kladdens eget ID, saa den ikke duplikeres. */
  resumeDraft?: GuideDraft | null
  userEmail: string
  /** Til "Ansvarlig for gennemgang"-vælgeren - samme kilde som GuideLibrary allerede læser. */
  users?: Array<{ email: string; fullName: string }>
  linkTargets?: GuideLinkOption[]
  linkCatalog?: GuideLinkEntry[]
  /** Bevarer revisionsnummeret når en allerede oprettet review-revision redigeres. */
  preserveVersion?: boolean
  submitLabel?: string
  titleOverride?: string
  descriptionOverride?: string
  /** "Ret guiden": the open reports on the guide, shown beside the editor. The selected ones are fixed by this revision. */
  feedbackPanel?: { items: GuideFeedback[]; selectedIds: string[]; onToggle(id: string): void }
}

function emptySection(): GuideSection {
  return { id: newId('sec'), heading: '', steps: [{ id: newId('step'), text: '', imageIds: [] }] }
}

/** Miniature af et gemt billede (loader objekt-URL fra chunked KV). */
function ImageThumb({ imageId, onRemove, onRotate }: { imageId: string; onRemove?: () => void; onRotate?: () => Promise<void> }) {
  const { t } = useLibraryLanguage()
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [rotating, setRotating] = useState(false)

  useEffect(() => {
    let cancelled = false
    fileStorage.getImageObjectUrl(imageId)
      .then((u) => { if (!cancelled) setUrl(u) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [imageId])

  return (
    <div className="relative group/thumb h-20 w-20 rounded-md border border-border overflow-hidden bg-muted/50 flex items-center justify-center shrink-0">
      {url ? (
        <img src={url} alt="" className="h-full w-full object-cover" />
      ) : (
        <ImageIcon size={24} className={cn('text-muted-foreground', failed && 'text-destructive')} />
      )}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-0.5 right-0.5 h-5 w-5 rounded-full bg-destructive text-destructive-foreground flex items-center justify-center opacity-0 group-hover/thumb:opacity-100 focus-visible:opacity-100 transition-opacity"
          aria-label={t.guideEditor.removeImage}
        >
          <X size={12} weight="bold" />
        </button>
      )}
      {onRotate && (
        <button
          type="button"
          disabled={rotating}
          onClick={async () => {
            setRotating(true)
            try { await onRotate() }
            catch (error) { toast.error(error instanceof Error ? error.message : t.guideEditor.rotateImageFailed) }
            finally { setRotating(false) }
          }}
          className="absolute bottom-0.5 right-0.5 h-6 w-6 rounded bg-card text-foreground border border-border flex items-center justify-center disabled:opacity-50"
          aria-label={t.guideEditor.rotateImage}
          title={t.guideEditor.rotateImage}
        >
          <ArrowClockwise size={16} className={cn(rotating && 'animate-spin')} />
        </button>
      )}
    </div>
  )
}

/** Drop-zone + fil-vælger, der uploader billeder til fileStorage og returnerer fileIds. */
function ImageDropZone({ onUploaded, compact }: { onUploaded: (fileIds: string[]) => void; compact?: boolean }) {
  const { t } = useLibraryLanguage()
  const [isDragging, setIsDragging] = useState(false)
  const [isUploading, setIsUploading] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const uploadFiles = useCallback(async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name))
    if (images.length === 0) {
      toast.error(t.guideEditor.onlyImagesAllowed)
      return
    }
    setIsUploading(true)
    // Samtidig i stedet for ét billede ad gangen – hver upload er en rundtur til det delte drev.
    const results = await Promise.all(images.map((file) => fileStorage.uploadImage(file).then((stored) => stored.fileId, (error) => {
      toast.error(error instanceof Error ? error.message : t.guideEditor.uploadImageFailed)
      return null
    })))
    setIsUploading(false)
    const ids = results.filter((id): id is string => id !== null)
    if (ids.length > 0) onUploaded(ids)
  }, [onUploaded])

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={t.guideEditor.dropImagesHint}
      title={t.guideEditor.dropImagesHint}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setIsDragging(false)
        uploadFiles(Array.from(e.dataTransfer.files))
      }}
      onClick={(e) => { if (e.target !== inputRef.current) inputRef.current?.click() }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputRef.current?.click() } }}
      onPaste={(e) => {
        const images = Array.from(e.clipboardData.items)
          .filter((item) => item.type.startsWith('image/'))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null)
        if (images.length === 0) return
        e.preventDefault()
        void uploadFiles(images)
      }}
      className={cn(
        'rounded-md border border-dashed transition-colors cursor-pointer flex items-center justify-center gap-2 text-muted-foreground hover:border-primary/50 hover:text-primary',
        compact ? 'h-20 w-20 shrink-0' : 'h-20 px-4',
        isDragging && 'border-primary bg-primary/5 text-primary',
        isUploading && 'opacity-50 pointer-events-none'
      )}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) uploadFiles(Array.from(e.target.files))
          e.target.value = ''
        }}
      />
      {isUploading ? <CircleNotch size={compact ? 22 : 20} className="animate-spin" aria-label={t.guideEditor.uploading} /> : <ImageIcon size={compact ? 22 : 20} />}
      {!compact && <span className="text-xs font-medium">{isUploading ? t.guideEditor.uploading : t.guideEditor.dropImagesHint}</span>}
    </div>
  )
}

export function GuideEditor({ open, onOpenChange, onSave, onDraftChange, editGuide, categories, onCreateCategory, importDraft, resumeDraft, userEmail, users = [], linkTargets = [], linkCatalog = linkTargets, preserveVersion = false, submitLabel, titleOverride, descriptionOverride, feedbackPanel }: GuideEditorProps) {
  const { t, language: appLanguage, kind } = useLibraryLanguage()
  const changeDraft = useCallback((guideId: string, draft: GuideDraft | null) => {
    if (onDraftChange) { onDraftChange(guideId, draft); return }
    void trackPendingWrite(draft ? saveDraft(draft, kind) : deleteDraft(guideId, kind))
      .catch((error) => console.error('Kunne ikke gemme/slette guide-kladde:', error))
  }, [onDraftChange, kind])
  const richLabels = GUIDE_RICH_TEXT_LABELS[appLanguage]
  const feedbackLabels = t.guideLibrary.feedbackQueue
  // Steps the ticked reports in the "Ret guiden" panel point at, marked beside the step number.
  const flaggedStepIds = new Set((feedbackPanel?.items || []).flatMap(item => item.stepId && feedbackPanel?.selectedIds.includes(item.id) ? [item.stepId] : []))
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState<string>(categories[0] || 'General')
  const [tags, setTags] = useState('')
  const [language, setLanguage] = useState<GuideLanguage | 'auto'>('auto')
  const [isCreatingCategory, setIsCreatingCategory] = useState(false)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [sections, setSections] = useState<GuideSection[]>([emptySection()])
  const [activeStepId, setActiveStepId] = useState('')
  const linkWarnings = useMemo(() => collectGuideLinks({ sections }).map(target => resolveGuideLink(target, linkCatalog))
    .filter(result => result.status !== 'available'), [sections, linkCatalog])
  const [coverImageId, setCoverImageId] = useState<string | undefined>()
  const [reviewInterval, setReviewInterval] = useState<number | null>(null)
  // yyyy-MM-dd - kun relevant naar reviewInterval er sat. Lader brugeren staggere
  // naeste-tjek-datoen i stedet for at den altid bliver "i dag + interval".
  const [nextReviewDate, setNextReviewDate] = useState<string>(() => todayDateString())
  const [responsibleEmail, setResponsibleEmail] = useState(userEmail)
  const [changeNote, setChangeNote] = useState('')
  const [wordFile, setWordFile] = useState<File | null>(null)
  const [stagedWordFile, setStagedWordFile] = useState<StoredFile | null>(null)
  const stagedUploadRef = useRef<{ file: File; upload: Promise<StoredFile> } | null>(null)
  const draftGenerationRef = useRef(0)
  const [preserveWordLayout, setPreserveWordLayout] = useState(false)
  const [originalPdf, setOriginalPdf] = useState<{ url: string; name: string } | null>(null)
  const [removeWordAttachment, setRemoveWordAttachment] = useState(false)
  const [restoredVersionFields, setRestoredVersionFields] = useState<{
    content?: string
    fileUrl?: string
    wordFileName?: string
    fileSize?: number
    preserveWordLayout?: boolean
    previewPdfUrl?: string
  } | null>(null)
  const [history, setHistory] = useState<GuideVersionEntry[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isSavingDraft, setIsSavingDraft] = useState(false)
  const manualSaveInProgress = useRef(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [newGuideId, setNewGuideId] = useState(() => newId('guide'))
  // Tværgående deling (Fase 3): andre teams denne guide skal ligge hos, ud over eget team.
  // `otherTeamCodes` er ALTID "andre" (eget team indgår aldrig i checkbox-listen `allTeams`
  // nedenfor), så der er ingen tvetydighed om retning uanset hvem der redigerer guiden.
  const [allTeams, setAllTeams] = useState<RegisteredTeam[]>([])
  const [currentTeamCode, setCurrentTeamCode] = useState<string | undefined>()
  const [otherTeamCodes, setOtherTeamCodes] = useState<string[]>([])
  // Fundet ugemt kladde ved åbning — tilbydes til genskabelse, aldrig anvendt automatisk.
  const [detectedDraft, setDetectedDraft] = useState<GuideDraft | null>(null)
  // Billeder uploadet i denne session — slettes igen hvis brugeren annullerer.
  const sessionImagesRef = useRef<string[]>([])
  // Original PDF stored by an import in this session — removed again if the import is cancelled.
  const sessionPdfRef = useRef<string | null>(null)
  const wordInputRef = useRef<HTMLInputElement>(null)
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    if (!window.electronRegistry) return
    Promise.all([
      window.electronRegistry.listTeams(),
      window.electronRegistry.getCurrentTeam(),
    ]).then(([teams, current]) => {
      setCurrentTeamCode(current?.folderName)
      setAllTeams(teams.filter((team) => team.teamId !== current?.teamId))
    })
  }, [])

  const migrated = useMemo(() => (editGuide ? migrateGuide(editGuide) : undefined), [editGuide])
  const draftId = migrated?.id || newGuideId

  useEffect(() => {
    if (!open) return
    setActiveStepId('')
    let newId_ = newGuideId
    if (migrated) {
      setTitle(migrated.title)
      setCategory(migrated.category)
      setTags(migrated.tags.join(', '))
      setLanguage(migrated.language || 'auto')
      setSections(migrated.sections && migrated.sections.length > 0
        ? migrated.sections.map((s) => ({ ...s, steps: s.steps.map((st) => ({ ...st, imageIds: [...st.imageIds] })) }))
        : [emptySection()])
      setPreserveWordLayout(migrated.preserveWordLayout === true)
      setOriginalPdf(migrated.originalPdfUrl ? { url: migrated.originalPdfUrl, name: migrated.originalPdfName || `${migrated.title}.pdf` } : null)
      setCoverImageId(migrated.coverImageId)
      setReviewInterval(migrated.reviewIntervalMonths ?? null)
      // Forudfyldt med guidens NUVAERENDE naeste-tjek - en almindelig redigering
      // (fx en tekstrettelse) flytter derfor ikke automatisk gennemgangs-fristen.
      setNextReviewDate(migrated.nextReviewAt ? timestampToDateString(migrated.nextReviewAt) : todayDateString())
      setResponsibleEmail(migrated.responsibleEmail || migrated.author || userEmail)
      getVersionHistory(migrated.id, kind).then(setHistory).catch(() => setHistory([]))
    } else {
      newId_ = newId('guide')
      setNewGuideId(newId_)
      setTitle(importDraft?.title || '')
      setCategory(categories[0] || 'General')
      setTags('')
      setLanguage(importDraft?.language || 'auto')
      setSections(importDraft?.sections.length ? importDraft.sections : [emptySection()])
      setPreserveWordLayout(importDraft?.preserveWordLayout === true)
      setOriginalPdf(importDraft?.originalPdf ? { url: importDraft.originalPdf.url, name: importDraft.originalPdf.filename } : null)
      setCoverImageId(undefined)
      setReviewInterval(null)
      setNextReviewDate(todayDateString())
      setResponsibleEmail(userEmail)
      setHistory([])
    }
    setChangeNote('')
    setWordFile(importDraft?.originalFile || null)
    setStagedWordFile(resumeDraft?.wordFileUrl ? {
      url: resumeDraft.wordFileUrl,
      filename: resumeDraft.wordFileName || 'guide.docx',
      size: resumeDraft.wordFileSize || 0,
      uploadedAt: resumeDraft.lastAutoSavedAt,
    } : null)
    stagedUploadRef.current = null
    draftGenerationRef.current++
    setRemoveWordAttachment(false)
    setRestoredVersionFields(null)
    setShowHistory(false)
    setIsCreatingCategory(false)
    setNewCategoryName('')
    setOtherTeamCodes((migrated?.sharedWithTeamCodes || []).filter((code) => code !== currentTeamCode))
    setDetectedDraft(null)
    // Genoptaget kladde laegges OVEN PAA det ovenstaaende, saa den virker ens
    // uanset om den hoerer til en ny guide eller til en allerede udgivet guide
    // der bliver rettet. Kladden beholder sit eget ID og overskriver derfor sig
    // selv i stedet for at efterlade en ny, foraeldreloes kladde hver gang.
    if (resumeDraft) {
      if (!migrated) { newId_ = resumeDraft.guideId; setNewGuideId(newId_) }
      setTitle(resumeDraft.title)
      setCategory(resumeDraft.category || categories[0] || 'General')
      setTags(resumeDraft.tags)
      setLanguage(resumeDraft.language)
      setSections(resumeDraft.sections.length ? resumeDraft.sections : [emptySection()])
      setPreserveWordLayout(resumeDraft.preserveWordLayout === true)
      setOriginalPdf(resumeDraft.originalPdfUrl ? { url: resumeDraft.originalPdfUrl, name: resumeDraft.originalPdfName || `${resumeDraft.title}.pdf` } : null)
      setCoverImageId(resumeDraft.coverImageId)
      setReviewInterval(resumeDraft.reviewInterval)
      setNextReviewDate(resumeDraft.nextReviewDate || todayDateString())
      setResponsibleEmail(resumeDraft.responsibleEmail || userEmail)
      setOtherTeamCodes(resumeDraft.otherTeamCodes)
    }
    // En autogemt kladde fra en tidligere afbrudt session (crash/lukket vindue)
    // tilbydes til genskabelse, men anvendes ALDRIG automatisk — brugeren skal
    // eksplicit vælge, ellers kunne en kladde overraskende overskrive frisk
    // indhold der lige er hentet fra den udgivne guide. Genoptager man bevidst
    // en kladde, er indholdet allerede lagt ind, saa banneret ville være støj.
    if (!resumeDraft) getDraft(migrated?.id || newId_, kind).then((draft) => { if (draft) setDetectedDraft(draft) }).catch(() => {})
    // Billeder fra et importeret dokument uploades allerede før editoren åbner —
    // de skal ryddes op på lige fod med session-billeder, hvis brugeren fortryder.
    sessionImagesRef.current = importDraft ? importDraft.sections.flatMap((s) => s.steps.flatMap((st) => st.imageIds)) : []
    sessionPdfRef.current = importDraft?.originalPdf?.url ?? null
  }, [open, migrated, categories, importDraft, resumeDraft, currentTeamCode, userEmail])

  const hasUnsavedChanges = useMemo(() => {
    if (!open) return false
    if (migrated) {
      return title !== migrated.title
        || category !== migrated.category
        || tags !== migrated.tags.join(', ')
        || language !== (migrated.language || 'auto')
        || JSON.stringify(sections) !== JSON.stringify(migrated.sections?.length ? migrated.sections : [emptySection()])
        || coverImageId !== migrated.coverImageId
        || reviewInterval !== (migrated.reviewIntervalMonths ?? null)
        || nextReviewDate !== (migrated.nextReviewAt ? timestampToDateString(migrated.nextReviewAt) : todayDateString())
        || responsibleEmail !== (migrated.responsibleEmail || migrated.author || userEmail)
        || wordFile !== null
        || stagedWordFile !== null
        || removeWordAttachment
        || preserveWordLayout !== (migrated.preserveWordLayout === true)
        || (originalPdf?.url ?? undefined) !== migrated.originalPdfUrl
        || restoredVersionFields !== null
        || JSON.stringify([...otherTeamCodes].sort()) !== JSON.stringify([...(migrated.sharedWithTeamCodes || []).filter((code) => code !== currentTeamCode)].sort())
    }
    return title.trim() !== '' || tags.trim() !== '' || wordFile !== null || stagedWordFile !== null || originalPdf !== null || otherTeamCodes.length > 0
      || sections.some((s) => s.heading.trim() || s.steps.some((st) => st.text.trim() || st.imageIds.length > 0))
  }, [open, migrated, title, category, tags, sections, coverImageId, reviewInterval, nextReviewDate, responsibleEmail, wordFile, stagedWordFile, removeWordAttachment, preserveWordLayout, originalPdf, restoredVersionFields, otherTeamCodes, currentTeamCode, userEmail])

  const cleanupSessionImages = useCallback(() => {
    // Samtidige sletninger i baggrunden – brugeren skal ikke vente paa oprydningen.
    const urls = [
      ...sessionImagesRef.current.map((id) => `kv://${id}`),
      ...(sessionPdfRef.current ? [sessionPdfRef.current] : []),
    ]
    sessionImagesRef.current = []
    sessionPdfRef.current = null
    if (urls.length === 0) return
    void trackPendingWrite(Promise.all(urls.map((url) => fileStorage.deleteFile(url).catch(() => { /* allerede væk */ }))))
  }, [])

  const discardDraft = useCallback(() => {
    draftGenerationRef.current++
    setDetectedDraft(null)
    changeDraft(draftId, null)
  }, [draftId, changeDraft])

  const currentDraft = useCallback((): GuideDraft => ({
    guideId: draftId,
    title,
    category,
    tags,
    language,
    sections,
    preserveWordLayout,
    wordFileUrl: stagedWordFile?.url,
    wordFileName: stagedWordFile?.filename,
    wordFileSize: stagedWordFile?.size,
    originalPdfUrl: originalPdf?.url,
    originalPdfName: originalPdf?.name,
    coverImageId,
    reviewInterval,
    nextReviewDate,
    responsibleEmail,
    otherTeamCodes,
    savedBy: userEmail,
    lastAutoSavedAt: Date.now(),
  }), [draftId, title, category, tags, language, sections, preserveWordLayout, stagedWordFile, originalPdf, coverImageId, reviewInterval, nextReviewDate, responsibleEmail, otherTeamCodes, userEmail])

  const stageWordFile = useCallback(async (file: File): Promise<StoredFile> => {
    if (stagedUploadRef.current?.file !== file) {
      stagedUploadRef.current = {
        file,
        upload: (async () => {
          if (preserveWordLayout) await (await import('@/lib/validateDocx')).validateDocx(file)
          return fileStorage.uploadFile(file)
        })(),
      }
    }
    try {
      const stored = await stagedUploadRef.current.upload
      if (stagedUploadRef.current?.file === file) setStagedWordFile(stored)
      return stored
    } catch (error) {
      if (stagedUploadRef.current?.file === file) stagedUploadRef.current = null
      throw error
    }
  }, [preserveWordLayout])

  const saveCurrentDraft = useCallback(async () => {
    const generation = draftGenerationRef.current
    const stored = wordFile ? await stageWordFile(wordFile) : stagedWordFile
    if (generation !== draftGenerationRef.current) return
    await saveDraft({
      ...currentDraft(),
      wordFileUrl: stored?.url,
      wordFileName: stored?.filename,
      wordFileSize: stored?.size,
    }, kind)
  }, [wordFile, stagedWordFile, stageWordFile, currentDraft, kind])

  // Forlader man editoren uden at gemme, skal arbejdet kunne findes igen. Derfor
  // beholdes BAADE kladden og de billeder der er uploadet undervejs - ryddes de
  // som "ubrugte", peger kladden bagefter paa billeder der ikke findes.
  // Venter kun paa en nyvalgt Word-fils upload (kladden skal pege paa den gemte fil);
  // selve kladden gemmes i baggrunden af changeDraft.
  const prepareDraftToKeep = useCallback(async (): Promise<GuideDraft> => {
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    draftGenerationRef.current++
    sessionImagesRef.current = []
    sessionPdfRef.current = null
    const stored = wordFile ? await stageWordFile(wordFile) : stagedWordFile
    return {
      ...currentDraft(),
      wordFileUrl: stored?.url,
      wordFileName: stored?.filename,
      wordFileSize: stored?.size,
    }
  }, [wordFile, stagedWordFile, stageWordFile, currentDraft])

  const restoreDraft = () => {
    if (!detectedDraft) return
    setTitle(detectedDraft.title)
    setCategory(detectedDraft.category)
    setTags(detectedDraft.tags)
    setLanguage(detectedDraft.language)
    setSections(detectedDraft.sections)
    setPreserveWordLayout(detectedDraft.preserveWordLayout === true)
    setWordFile(null)
    setStagedWordFile(detectedDraft.wordFileUrl ? {
      url: detectedDraft.wordFileUrl, filename: detectedDraft.wordFileName || 'guide.docx',
      size: detectedDraft.wordFileSize || 0, uploadedAt: detectedDraft.lastAutoSavedAt,
    } : null)
    stagedUploadRef.current = null
    draftGenerationRef.current++
    setCoverImageId(detectedDraft.coverImageId)
    setReviewInterval(detectedDraft.reviewInterval)
    setNextReviewDate(detectedDraft.nextReviewDate || todayDateString())
    setResponsibleEmail(detectedDraft.responsibleEmail || userEmail)
    setOtherTeamCodes(detectedDraft.otherTeamCodes)
    setOriginalPdf(detectedDraft.originalPdfUrl ? { url: detectedDraft.originalPdfUrl, name: detectedDraft.originalPdfName || `${detectedDraft.title}.pdf` } : null)
    setDetectedDraft(null)
  }

  // Autogemmer en kladde et par sekunder efter sidste tastetryk, så et crash/
  // lukket vindue midt i arbejdet ikke koster alt indhold. Kun én kladde pr.
  // guide-id ad gangen (overskriver sig selv); ryddes ved gem/annuller/luk.
  useEffect(() => {
    if (!open || detectedDraft) return
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    autoSaveTimerRef.current = setTimeout(() => {
      saveCurrentDraft().catch((error) => console.error('Kunne ikke autogemme guide-kladde:', error))
    }, 4000)
    return () => { if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current) }
  }, [open, detectedDraft, saveCurrentDraft])

  useUnsavedChanges({
    hasUnsavedChanges,
    onConfirmedExit: () => {
      void prepareDraftToKeep()
        .then((draft) => changeDraft(draft.guideId, draft))
        .catch((error) => console.error('Kunne ikke gemme guide-kladde:', error))
      onOpenChange(false)
    },
    enabled: open,
  })

  const updateSection = (sectionId: string, patch: Partial<GuideSection>) => {
    setSections((prev) => prev.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)))
  }

  const moveSection = (index: number, direction: -1 | 1) => {
    setSections((prev) => {
      const next = [...prev]
      const target = index + direction
      if (target < 0 || target >= next.length) return prev
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
  }

  const removeSection = (sectionId: string) => {
    setSections((prev) => (prev.length > 1 ? prev.filter((s) => s.id !== sectionId) : prev))
  }

  const updateStep = (sectionId: string, stepId: string, richContent: GuideRichContent) => {
    setSections((prev) => prev.map((s) => s.id === sectionId
      ? { ...s, steps: s.steps.map((st) => (st.id === stepId ? { ...st, text: richContent.text, richContent } : st)) }
      : s))
  }

  const moveStep = (sectionId: string, stepIndex: number, direction: -1 | 1) => {
    setSections((prev) => prev.map((s) => {
      if (s.id !== sectionId) return s
      const steps = [...s.steps]
      const target = stepIndex + direction
      if (target < 0 || target >= steps.length) return s
      ;[steps[stepIndex], steps[target]] = [steps[target], steps[stepIndex]]
      return { ...s, steps }
    }))
  }

  const removeStep = (sectionId: string, stepId: string) => {
    setSections((prev) => prev.map((s) => s.id === sectionId && s.steps.length > 1
      ? { ...s, steps: s.steps.filter((st) => st.id !== stepId) }
      : s))
  }

  const addStep = (sectionId: string) => {
    setSections((prev) => prev.map((s) => s.id === sectionId
      ? { ...s, steps: [...s.steps, { id: newId('step'), text: '', imageIds: [] }] }
      : s))
  }

  const addStepImages = (sectionId: string, stepId: string, fileIds: string[]) => {
    sessionImagesRef.current.push(...fileIds)
    setSections((prev) => prev.map((s) => s.id === sectionId
      ? { ...s, steps: s.steps.map((st) => (st.id === stepId ? { ...st, imageIds: [...st.imageIds, ...fileIds] } : st)) }
      : s))
  }

  const rotateImage = async (imageId: string): Promise<string> => {
    const rotated = await rotateGuideImage(await fileStorage.downloadFile(`kv://${imageId}`))
    const stored = await fileStorage.uploadImage(new File([rotated], `rotated-${Date.now()}.png`, { type: 'image/png' }))
    sessionImagesRef.current.push(stored.fileId)
    return stored.fileId
  }

  const removeStepImage = (sectionId: string, stepId: string, imageId: string) => {
    setSections((prev) => prev.map((s) => s.id === sectionId
      ? { ...s, steps: s.steps.map((st) => (st.id === stepId ? { ...st, imageIds: st.imageIds.filter((i) => i !== imageId) } : st)) }
      : s))
    // Kun billeder fra denne session slettes fysisk — gemte billeder kan indgå i versionshistorik.
    if (sessionImagesRef.current.includes(imageId)) {
      sessionImagesRef.current = sessionImagesRef.current.filter((i) => i !== imageId)
      void trackPendingWrite(fileStorage.deleteFile(`kv://${imageId}`)).catch(() => { /* ignorér */ })
    }
  }

  const restoreVersion = (entry: GuideVersionEntry) => {
    setTitle(entry.snapshot.title)
    setCategory(entry.snapshot.category)
    setTags(entry.snapshot.tags.join(', '))
    setSections(entry.snapshot.sections.length > 0
      ? entry.snapshot.sections.map((s) => ({ ...s, steps: s.steps.map((st) => ({ ...st, imageIds: [...st.imageIds] })) }))
      : [emptySection()])
    setCoverImageId(entry.snapshot.coverImageId)
    if (entry.snapshot.schemaVersion === 2) {
      setLanguage(entry.snapshot.language || 'auto')
      setReviewInterval(entry.snapshot.reviewIntervalMonths ?? null)
      setOtherTeamCodes((entry.snapshot.sharedWithTeamCodes || []).filter((code) => code !== currentTeamCode))
      setRestoredVersionFields({
        content: entry.snapshot.content,
        fileUrl: entry.snapshot.fileUrl,
        wordFileName: entry.snapshot.wordFileName,
        fileSize: entry.snapshot.fileSize,
        preserveWordLayout: entry.snapshot.preserveWordLayout,
        previewPdfUrl: entry.snapshot.previewPdfUrl,
      })
      setOriginalPdf(entry.snapshot.originalPdfUrl ? { url: entry.snapshot.originalPdfUrl, name: entry.snapshot.originalPdfName || `${entry.snapshot.title}.pdf` } : null)
    } else {
      // Ældre historik indeholder kun titel/kategori/tags/sektioner/billede.
      // Ukendte felter bevares derfor fra den aktive version.
      setRestoredVersionFields(null)
    }
    setWordFile(null)
    setStagedWordFile(null)
    stagedUploadRef.current = null
    draftGenerationRef.current++
    setPreserveWordLayout(entry.snapshot.preserveWordLayout === true)
    setRemoveWordAttachment(false)
    setChangeNote(`${t.guideEditor.restoredFromVersionPrefix} ${entry.version}`)
    setShowHistory(false)
    toast.success(`${t.guideEditor.versionRestoredPrefix} ${entry.version} ${t.guideEditor.versionRestoredSuffix}`)
  }

  const handleCreateCategory = () => {
    const name = newCategoryName.trim()
    if (!name) {
      toast.error(t.guideEditor.categoryNameEmpty)
      return
    }
    if (categories.some((c) => c.toLowerCase() === name.toLowerCase())) {
      toast.error(t.guideEditor.categoryExists)
      return
    }
    if (onCreateCategory?.(name)) {
      setCategory(name)
      setIsCreatingCategory(false)
      setNewCategoryName('')
      toast.success(`${t.guideEditor.categoryCreatedPrefix} "${name}" ${t.guideEditor.categoryCreatedSuffix}`)
    }
  }

  // Bygger den endelige sharedWithTeamCodes-liste (ALLE deltagende teams inkl. eget) ud fra
  // de valgte "andre teams" — undefined når ingen andre teams er valgt (normal lokal guide).
  const resolveSharedWithTeamCodes = (): string[] | undefined => {
    if (otherTeamCodes.length === 0) return undefined
    const codes = currentTeamCode ? [currentTeamCode, ...otherTeamCodes] : [...otherTeamCodes]
    return Array.from(new Set(codes))
  }

  const retainedFileUrl = restoredVersionFields ? restoredVersionFields.fileUrl : migrated?.fileUrl
  const retainedWordFileName = restoredVersionFields ? restoredVersionFields.wordFileName : migrated?.wordFileName

  // Bygger et Guide-objekt af den aktuelle, endnu IKKE gemte formular-tilstand — bruges
  // til preview, så man kan se guiden som den vil se ud, før man trykker Gem.
  const buildDraftGuide = (): Guide => {
    const cleanedSections = sections
      .map((s) => ({
        ...s,
        ...prepareSectionHeading(s),
        steps: s.steps
          .map((st) => ({ ...st, ...prepareStepContent(st) }))
          .filter((st) => st.text.trim() || st.imageIds.length > 0),
      }))
      .filter((s) => s.heading || s.steps.length > 0)
    const tagArray = tags.split(',').map((t) => t.trim()).filter(Boolean)
    const now = Date.now()
    const resolvedLanguage: GuideLanguage = language === 'auto'
      ? detectLanguage(guidePlainText({ title, tags: tagArray, category, sections: cleanedSections, content: migrated?.content || '', id: '', createdAt: 0, updatedAt: 0 } as Guide), 'da')
      : language
    return {
      id: migrated?.id || newGuideId,
      schemaVersion: 2,
      title: title.trim() || t.guideEditor.untitledPreview,
      category,
      tags: tagArray,
      language: resolvedLanguage,
      content: restoredVersionFields ? (restoredVersionFields.content || '') : (migrated?.content || ''),
      sections: cleanedSections,
      preserveWordLayout,
      coverImageId,
      version: migrated ? migrated.version : '1.00',
      author: migrated?.author || userEmail,
      createdBy: migrated?.createdBy || userEmail,
      updatedBy: userEmail,
      responsibleEmail,
      createdAt: migrated?.createdAt || now,
      updatedAt: now,
      reviewIntervalMonths: reviewInterval,
      nextReviewAt: reviewInterval ? dateStringToTimestamp(nextReviewDate) : null,
      lastReviewedAt: now,
      fileUrl: stagedWordFile?.url || (removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.fileUrl : migrated?.fileUrl)),
      wordFileName: stagedWordFile?.filename || (removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.wordFileName : migrated?.wordFileName)),
      fileSize: stagedWordFile?.size || (removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.fileSize : migrated?.fileSize)),
      previewPdfUrl: wordFile || stagedWordFile || removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.previewPdfUrl : migrated?.previewPdfUrl),
      originalPdfUrl: originalPdf?.url,
      originalPdfName: originalPdf?.name,
      sharedWithTeamCodes: resolveSharedWithTeamCodes(),
    }
  }

  const handleSave = async () => {
    if (manualSaveInProgress.current) return
    if (!title.trim()) {
      toast.error(t.guideEditor.titleRequired)
      return
    }
    if (linkWarnings.length > 0 && !window.confirm(richLabels.continueWithLinks)) return
    const cleanedSections = sections
      .map((s) => ({
        ...s,
        ...prepareSectionHeading(s),
        steps: s.steps
          .map((st) => ({ ...st, ...prepareStepContent(st) }))
          .filter((st) => st.text.trim() || st.imageIds.length > 0),
      }))
      .filter((s) => s.heading || s.steps.length > 0)

    if (preserveWordLayout && !wordFile && !stagedWordFile && (removeWordAttachment || !retainedFileUrl)) {
      toast.error(t.guideEditor.wordFileRequired)
      return
    }
    if (cleanedSections.length === 0 && !wordFile && !stagedWordFile && !retainedFileUrl && !originalPdf) {
      toast.error(t.guideEditor.atLeastOneSectionRequired)
      return
    }

    manualSaveInProgress.current = true
    setIsSaving(true)
    try {
      const now = Date.now()
      const tagArray = tags.split(',').map((t) => t.trim()).filter(Boolean)

      let fileUrl = removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.fileUrl : migrated?.fileUrl)
      let wordFileName = removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.wordFileName : migrated?.wordFileName)
      let fileSize = removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.fileSize : migrated?.fileSize)
      let previewPdfUrl = removeWordAttachment ? undefined : (restoredVersionFields ? restoredVersionFields.previewPdfUrl : migrated?.previewPdfUrl)
      const needsPreview = preserveWordLayout && Boolean(wordFile || stagedWordFile || !previewPdfUrl)
      if (needsPreview && !window.electronGuides?.renderPdf) throw new Error('PDF-visning kræver appens lokale dokumentkonverter')
      // Word-filens upload og PDF-visningskopien er uafhaengige, saa de koerer samtidig
      // i stedet for to lange rundture til det delte drev efter hinanden.
      const previewUpload: Promise<string | undefined> = needsPreview
        ? (async () => {
            const original = wordFile || await fileStorage.downloadFile(stagedWordFile?.url || retainedFileUrl!)
            const pdf = await window.electronGuides!.renderPdf({ data: await original.arrayBuffer() })
            const preview = await fileStorage.uploadPdf(new File([pdf], `${title.trim()}.pdf`, { type: 'application/pdf' }))
            return preview.url
          })()
        : Promise.resolve(previewPdfUrl)
      let stored: StoredFile | null
      try {
        [stored, previewPdfUrl] = await Promise.all([
          wordFile ? stageWordFile(wordFile) : Promise.resolve(stagedWordFile),
          previewUpload,
        ])
      } catch (error) {
        // En visningskopi, der blev faerdig selvom Word-filen fejlede, bruges aldrig.
        if (needsPreview) void previewUpload.then((url) => { if (url) void fileStorage.deleteFile(url).catch(() => {}) }, () => {})
        throw error
      }
      if (stored) {
        // Den gamle vedhæftning tilhører fortsat den udgivne version, indtil
        // revisionen er godkendt, og må derfor ikke slettes her.
        fileUrl = stored.url
        wordFileName = stored.filename
        fileSize = stored.size
      }

      const version = migrated ? (preserveVersion ? (migrated.version || '1.00') : bumpVersion(migrated.version)) : '1.00'
      const resolvedLanguage: GuideLanguage = language === 'auto'
        ? detectLanguage(guidePlainText({ ...(migrated || {}), title, tags: tagArray, category, sections: cleanedSections, content: migrated?.content || '', id: '', createdAt: 0, updatedAt: 0 } as Guide), 'da')
        : language
      const guide: Guide = {
        id: migrated?.id || newGuideId,
        schemaVersion: 2,
        title: title.trim(),
        category,
        tags: tagArray,
        language: resolvedLanguage,
        content: restoredVersionFields ? (restoredVersionFields.content || '') : (migrated?.content || ''),
        sections: cleanedSections,
        preserveWordLayout,
        coverImageId,
        version,
        author: migrated?.author || userEmail,
        createdBy: migrated?.createdBy || userEmail,
        updatedBy: userEmail,
        responsibleEmail,
        createdAt: migrated?.createdAt || now,
        updatedAt: now,
        reviewIntervalMonths: reviewInterval,
        nextReviewAt: reviewInterval ? dateStringToTimestamp(nextReviewDate) : null,
        lastReviewedAt: now,
        fileUrl,
        wordFileName,
        fileSize,
        previewPdfUrl: preserveWordLayout ? previewPdfUrl : undefined,
        originalPdfUrl: originalPdf?.url,
        originalPdfName: originalPdf?.name,
        sharedWithTeamCodes: resolveSharedWithTeamCodes(),
      }

      const draft: GuideDraft = {
        ...currentDraft(),
        wordFileUrl: stored?.url,
        wordFileName: stored?.filename,
        wordFileSize: stored?.size,
      }
      const keptSessionImages = sessionImagesRef.current
      const keptSessionPdf = sessionPdfRef.current
      sessionImagesRef.current = []
      sessionPdfRef.current = null
      let result: void | boolean
      try {
        result = await onSave(guide, changeNote.trim() || undefined, draft)
      } catch (error) {
        sessionImagesRef.current = keptSessionImages
        sessionPdfRef.current = keptSessionPdf
        throw error
      }
      if (result === false) {
        sessionImagesRef.current = keptSessionImages
        sessionPdfRef.current = keptSessionPdf
        return
      }
      draftGenerationRef.current++
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
      onOpenChange(false)
    } catch (error) {
      console.error('Kunne ikke gemme guide:', error)
      toast.error(wordPdfErrorMessage(error, appLanguage) || (error instanceof Error ? error.message : t.guideEditor.saveFailed))
    } finally {
      manualSaveInProgress.current = false
      setIsSaving(false)
    }
  }

  const handleSaveDraft = async () => {
    if (manualSaveInProgress.current) return
    manualSaveInProgress.current = true
    setIsSavingDraft(true)
    try {
      // Venter kun hvis en nyvalgt Word-fil stadig uploades; selve kladden gemmes i baggrunden.
      const draft = await prepareDraftToKeep()
      changeDraft(draft.guideId, draft)
      toast.success(t.guideEditor.draftSaved)
      onOpenChange(false)
    } catch {
      toast.error(t.guideEditor.draftSaveFailed)
    } finally {
      manualSaveInProgress.current = false
      setIsSavingDraft(false)
    }
  }

  const nextVersion = migrated ? (preserveVersion ? (migrated.version || '1.00') : bumpVersion(migrated.version)) : '1.00'

  return (
    <Dialog open={open} onOpenChange={(o) => { if (manualSaveInProgress.current || (!o && hasUnsavedChanges)) return; if (!o) cleanupSessionImages(); onOpenChange(o) }}>
      <DialogContent className="max-w-[96vw] xl:max-w-[1400px] w-[96vw] h-[94vh] max-h-[94vh] flex flex-col p-0">
        <DialogHeader className="px-6 pt-6 pb-4 border-b flex-shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div>
              <DialogTitle className="text-xl">
                {titleOverride || (migrated ? t.guideEditor.editTitle : t.guideEditor.newTitle)}
              </DialogTitle>
              <DialogDescription className="mt-1">
                {descriptionOverride || (migrated
                  ? <>Version {migrated.version || '1.00'} {t.guideEditor.versionArrowSuffix} <Badge variant="secondary" className="font-mono">{nextVersion}</Badge></>
                  : t.guideEditor.newGuideDescription)}
              </DialogDescription>
            </div>
            {migrated && history.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => setShowHistory((v) => !v)} className="gap-2 shrink-0">
                <ClockCounterClockwise size={16} />
                {t.guideEditor.historyButtonPrefix} ({history.length})
              </Button>
            )}
          </div>
        </DialogHeader>

        {detectedDraft && (
          <div className="mx-6 mt-4 flex items-center justify-between gap-4 rounded-md border border-accent/40 bg-accent/10 p-4 shrink-0">
            <div>
              <p className="text-sm font-bold">{t.guideEditor.draftFoundTitle}</p>
              <p className="text-sm text-muted-foreground mt-0.5">{t.guideEditor.draftFoundBody}</p>
            </div>
            <div className="flex gap-2 shrink-0">
              <Button variant="outline" size="sm" onClick={discardDraft}>{t.guideEditor.draftDiscard}</Button>
              <Button size="sm" onClick={restoreDraft}>{t.guideEditor.draftRestore}</Button>
            </div>
          </div>
        )}

        <div className={cn('flex flex-1 min-h-0 min-w-0 flex-col', feedbackPanel && 'lg:flex-row')}>
        <ScrollArea className="flex-1 min-h-0 min-w-0 w-full [&_[data-radix-scroll-area-viewport]>div]:!block">
          <div className="min-w-0 max-w-full px-4 sm:px-6 py-5 space-y-6">
            {showHistory && (
              <div className="rounded-md border border-border bg-muted/30 p-4 space-y-2">
                <h4 className="text-sm font-bold flex items-center gap-2">
                  <ClockCounterClockwise size={16} />
                  {t.guideEditor.versionHistory}
                </h4>
                {history.map((entry) => (
                  <div key={`${entry.version}-${entry.savedAt}`} className="flex items-center gap-3 p-2 rounded-lg bg-card border">
                    <Badge variant="outline" className="font-mono shrink-0">v{entry.version}</Badge>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-medium truncate">
                        {new Date(entry.savedAt).toLocaleString(appLanguage === 'en' ? 'en-US' : appLanguage === 'fi' ? 'fi-FI' : appLanguage === 'sv' ? 'sv-SE' : 'da-DK')} · {entry.savedBy}
                      </div>
                      {entry.changeNote && <div className="text-xs text-muted-foreground truncate">{entry.changeNote}</div>}
                    </div>
                    <Button variant="ghost" size="sm" onClick={() => restoreVersion(entry)} className="gap-1.5 shrink-0">
                      <ArrowCounterClockwise size={14} />
                      {t.guideEditor.restore}
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="space-y-2 sm:col-span-2 lg:col-span-4">
                <Label htmlFor="guide-title">{t.guideEditor.titleLabel}</Label>
                <Input
                  id="guide-title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t.guideEditor.titlePlaceholder}
                />
              </div>
              <div className="space-y-2">
                <Label>{t.guideEditor.categoryLabel}</Label>
                {isCreatingCategory ? (
                  <div className="flex items-center gap-2">
                    <Input
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateCategory() } }}
                      placeholder={t.guideEditor.newCategoryPlaceholder}
                      autoFocus
                    />
                    <Button size="icon" className="shrink-0 h-9 w-9" onClick={handleCreateCategory} aria-label={t.guideEditor.createCategoryAriaLabel}>
                      <Plus size={16} weight="bold" />
                    </Button>
                    <Button size="icon" variant="ghost" className="shrink-0 h-9 w-9" onClick={() => { setIsCreatingCategory(false); setNewCategoryName('') }} aria-label={t.common.cancel}>
                      <X size={16} />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <Select value={category} onValueChange={setCategory}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {onCreateCategory && (
                      <Button size="icon" variant="outline" className="shrink-0 h-9 w-9" onClick={() => setIsCreatingCategory(true)} title={t.guideEditor.createNewCategoryTitle}>
                        <Plus size={16} weight="bold" />
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="guide-tags">{t.guideEditor.tagsLabel}</Label>
                <Input
                  id="guide-tags"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder={t.guideEditor.tagsPlaceholder}
                />
              </div>
              <div className="space-y-2">
                <Label>{t.guideEditor.guideLanguageLabel}</Label>
                <Select value={language} onValueChange={(v) => setLanguage(v as GuideLanguage | 'auto')}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t.guideEditor.languageAuto}</SelectItem>
                    <SelectItem value="da">{t.guideEditor.languageDanish}</SelectItem>
                    <SelectItem value="en">{t.guideEditor.languageEnglish}</SelectItem>
                    <SelectItem value="fi">{t.guideEditor.languageFinnish}</SelectItem>
                    <SelectItem value="sv">{t.guideEditor.languageSwedish}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label className="flex items-center gap-2">
                  <Timer size={16} />
                  {t.guideEditor.reviewIntervalLabel}
                </Label>
                <Select
                  value={reviewInterval === null ? 'none' : String(reviewInterval)}
                  onValueChange={(v) => {
                    const value = v === 'none' ? null : Number(v)
                    setReviewInterval(value)
                    // Foreslaar en frisk naeste-tjek-dato ved hvert intervalskift - brugeren
                    // kan straks tilpasse den igen i feltet herunder.
                    const suggested = computeNextReviewAt(Date.now(), value)
                    setNextReviewDate(suggested ? timestampToDateString(suggested) : todayDateString())
                  }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {REVIEW_INTERVAL_CHOICES.map((choice) => (
                      <SelectItem key={choice.label} value={choice.value === null ? 'none' : String(choice.value)}>
                        {reviewIntervalLabel(choice.value, appLanguage)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {reviewInterval
                    ? `${t.guideEditor.reviewIntervalHintPrefix} ${reviewIntervalLabel(reviewInterval, appLanguage).toLowerCase()} ${t.guideEditor.reviewIntervalHintSuffix}`
                    : t.guideEditor.reviewIntervalHintNone}
                </p>
              </div>
              {reviewInterval !== null && (
                <div className="space-y-2">
                  <Label className="flex items-center gap-2">
                    <Timer size={16} />
                    {t.guideEditor.nextReviewDateLabel}
                  </Label>
                  <DatePickerField value={nextReviewDate} onChange={setNextReviewDate} />
                  <p className="text-xs text-muted-foreground">{t.guideEditor.nextReviewDateHint}</p>
                </div>
              )}
              <div className="space-y-2">
                <Label>{t.guideEditor.responsiblePersonLabel}</Label>
                <Select value={responsibleEmail} onValueChange={setResponsibleEmail}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(users.some((u) => u.email === responsibleEmail) ? users : [...users, { email: responsibleEmail, fullName: responsibleEmail }]).map((u) => (
                      <SelectItem key={u.email} value={u.email}>{u.fullName || u.email}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">{t.guideEditor.responsiblePersonHint}</p>
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t.guideEditor.coverImageLabel}</Label>
              <div className="flex items-center gap-3">
                {coverImageId ? (
                  <ImageThumb imageId={coverImageId} onRemove={() => setCoverImageId(undefined)} onRotate={async () => setCoverImageId(await rotateImage(coverImageId))} />
                ) : (
                  <ImageDropZone compact onUploaded={(ids) => { sessionImagesRef.current.push(...ids); setCoverImageId(ids[0]) }} />
                )}
              </div>
            </div>

            {!preserveWordLayout && <div className="space-y-4">
              <div className="flex items-center justify-between">
                <Label className="text-base font-bold">{t.guideEditor.sectionsLabel}</Label>
                <span className="text-xs text-muted-foreground">{t.guideEditor.numberingHint}</span>
              </div>

              {sections.map((section, sIndex) => (
                <div key={section.id} className="rounded-md border border-border bg-card p-4 space-y-3">
                  <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
                    <Badge variant="outline" className="mt-7 font-mono shrink-0">{sIndex + 1}.0</Badge>
                    <div className="flex-1 min-w-0">
                      <GuideStepEditor
                        step={{ id: `heading:${section.id}`, text: section.heading, richContent: section.headingRichContent, imageIds: [] }}
                        label={richLabels.heading}
                        placeholder={t.guideEditor.sectionHeadingPlaceholder}
                        variant="heading"
                        active={activeStepId === `section:${section.id}`}
                        onActivate={() => setActiveStepId(`section:${section.id}`)}
                        onChange={(content) => updateSection(section.id, { heading: content.text, headingRichContent: content })}
                        linkTargets={linkTargets}
                        disabled={isSaving}
                      />
                    </div>
                    <div className="col-start-2 flex items-center gap-1 sm:col-auto sm:mt-6">
                      <Button variant="ghost" size="icon" className="h-8 w-8" disabled={sIndex === 0} onClick={() => moveSection(sIndex, -1)}>
                        <ArrowUp size={16} />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" disabled={sIndex === sections.length - 1} onClick={() => moveSection(sIndex, 1)}>
                        <ArrowDown size={16} />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive" disabled={sections.length === 1} onClick={() => removeSection(section.id)}>
                        <Trash size={16} />
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-3 pl-2 border-l-2 border-primary/20 ml-3">
                    {section.steps.map((step, stIndex) => (
                      <div key={step.id} className="space-y-2">
                        <div className="flex items-start gap-2">
                          <Badge variant="secondary" className={cn('font-mono mt-7 shrink-0', flaggedStepIds.has(step.id) && 'gap-1 bg-amber-500/20 text-amber-900 ring-1 ring-amber-500/50 dark:text-amber-100')} title={flaggedStepIds.has(step.id) ? feedbackLabels.stepMarker : undefined}>
                            {flaggedStepIds.has(step.id) && <><ChatCircleText size={12} weight="bold" aria-hidden="true" /><span className="sr-only">{feedbackLabels.stepMarker}: </span></>}
                            {sIndex + 1}.{stIndex + 1}
                          </Badge>
                          <div className="flex-1 min-w-0">
                            <GuideStepEditor
                              step={step}
                              placeholder={t.guideEditor.stepPlaceholder}
                              active={activeStepId === `step:${step.id}`}
                              onActivate={() => setActiveStepId(`step:${step.id}`)}
                              onChange={(content) => updateStep(section.id, step.id, content)}
                              linkTargets={linkTargets}
                              disabled={isSaving}
                            />
                          </div>
                          <div className="mt-6 flex flex-col gap-1 shrink-0">
                            <Button variant="ghost" size="icon" className="h-7 w-7" disabled={stIndex === 0} onClick={() => moveStep(section.id, stIndex, -1)}>
                              <ArrowUp size={14} />
                            </Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7" disabled={stIndex === section.steps.length - 1} onClick={() => moveStep(section.id, stIndex, 1)}>
                              <ArrowDown size={14} />
                            </Button>
                            <Button variant="ghost" size="icon" className="h-7 w-7 text-destructive" disabled={section.steps.length === 1 && !step.text && step.imageIds.length === 0} onClick={() => removeStep(section.id, step.id)}>
                              <X size={14} />
                            </Button>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap ml-10">
                          {step.imageIds.map((imageId) => (
                            <ImageThumb
                              key={imageId}
                              imageId={imageId}
                              onRemove={() => removeStepImage(section.id, step.id, imageId)}
                              onRotate={async () => {
                                const rotatedId = await rotateImage(imageId)
                                setSections((current) => current.map((entry) => entry.id === section.id
                                  ? { ...entry, steps: entry.steps.map((currentStep) => currentStep.id === step.id
                                    ? { ...currentStep, imageIds: currentStep.imageIds.map((id) => id === imageId ? rotatedId : id) }
                                    : currentStep) }
                                  : entry))
                              }}
                            />
                          ))}
                          <ImageDropZone compact onUploaded={(ids) => addStepImages(section.id, step.id, ids)} />
                        </div>
                      </div>
                    ))}
                    <Button variant="outline" size="sm" onClick={() => addStep(section.id)} className="gap-1.5 ml-10">
                      <Plus size={14} weight="bold" />
                      {t.guideEditor.addStep}
                    </Button>
                  </div>
                </div>
              ))}

              <Button variant="outline" onClick={() => setSections((prev) => [...prev, emptySection()])} className="w-full gap-2 border-dashed">
                <Plus size={18} weight="bold" />
                {t.guideEditor.addSection}
              </Button>
            </div>}

            <div className="space-y-2">
              {originalPdf && (
                <>
                  <Label>{t.guideEditor.originalPdfLabel}</Label>
                  <div className="flex items-center gap-3 p-3 rounded-lg border bg-muted/30">
                    <FilePdf size={22} className="text-primary shrink-0" />
                    <span className="text-sm truncate flex-1">{originalPdf.name}</span>
                    <Button variant="outline" size="sm" className="shrink-0" onClick={async () => {
                      try { downloadBlob(await fileStorage.downloadFile(originalPdf.url), originalPdf.name) }
                      catch (error) { toast.error(error instanceof Error ? error.message : t.guideEditor.wordDownloadFailed) }
                    }}>{t.guideEditor.downloadPdf}</Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive shrink-0" onClick={() => setOriginalPdf(null)}>
                      <Trash size={16} />
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t.guideEditor.originalPdfHint}</p>
                </>
              )}
            </div>

            <div className="space-y-2">
              <Label>{preserveWordLayout ? t.guideEditor.originalWordLabel : t.guideEditor.wordAttachmentLabel}</Label>
              {wordFile ? (
                <div className="flex items-center gap-3 p-3 rounded-lg border bg-muted/30">
                  <FileDoc size={22} className="text-primary shrink-0" />
                  <span className="text-sm truncate flex-1">{wordFile.name}</span>
                  {!preserveWordLayout && <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive shrink-0" onClick={() => setWordFile(null)}>
                    <X size={16} />
                  </Button>}
                </div>
              ) : stagedWordFile ? (
                <div className="flex items-center gap-3 p-3 rounded-lg border bg-muted/30">
                  <FileDoc size={22} className="text-primary shrink-0" />
                  <span className="text-sm truncate flex-1">{stagedWordFile.filename}</span>
                </div>
              ) : retainedFileUrl && !removeWordAttachment ? (
                <div className="flex items-center gap-3 p-3 rounded-lg border bg-muted/30">
                  <FileDoc size={22} className="text-primary shrink-0" />
                  <span className="text-sm truncate flex-1">{retainedWordFileName}</span>
                  {!preserveWordLayout && <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive shrink-0" onClick={() => setRemoveWordAttachment(true)}>
                    <Trash size={16} />
                  </Button>}
                </div>
              ) : (
                <Button variant="outline" size="sm" onClick={() => wordInputRef.current?.click()} className="gap-2">
                  <Upload size={16} />
                  {t.guideEditor.attachWordFile}
                </Button>
              )}
              {preserveWordLayout && (
                <div className="flex flex-wrap gap-2">
                  {(wordFile || stagedWordFile || retainedFileUrl && !removeWordAttachment) && (
                    <Button variant="outline" size="sm" onClick={async () => {
                      try {
                        if (wordFile) downloadBlob(wordFile, wordFile.name)
                        else if (stagedWordFile) downloadBlob(await fileStorage.downloadFile(stagedWordFile.url), stagedWordFile.filename)
                        else if (retainedFileUrl) downloadBlob(await fileStorage.downloadFile(retainedFileUrl), retainedWordFileName || 'guide.docx')
                      }
                      catch (error) { toast.error(error instanceof Error ? error.message : t.guideEditor.wordDownloadFailed) }
                    }}>{t.guideEditor.downloadForWord}</Button>
                  )}
                  {window.electronGuides?.openInWord && (wordFile || stagedWordFile || retainedFileUrl && !removeWordAttachment) && (
                    <Button variant="outline" size="sm" disabled={isSaving} onClick={async () => {
                      try {
                        const blob = wordFile || (stagedWordFile
                          ? await fileStorage.downloadFile(stagedWordFile.url)
                          : await fileStorage.downloadFile(retainedFileUrl!))
                        await window.electronGuides!.openInWord({
                          fileName: wordFile?.name || stagedWordFile?.filename || retainedWordFileName || 'guide.docx',
                          data: await blob.arrayBuffer(),
                        })
                      } catch (error) { toast.error(error instanceof Error ? error.message : t.guideEditor.wordDownloadFailed) }
                    }}><FileDoc size={16} className="mr-2" />{t.guideEditor.openInWord}</Button>
                  )}
                  <Button variant="outline" size="sm" onClick={() => wordInputRef.current?.click()}>
                    <Upload size={16} className="mr-2" />{wordFile || stagedWordFile || retainedFileUrl ? t.guideEditor.replaceWordFile : t.guideEditor.attachWordFile}
                  </Button>
                </div>
              )}
              {(wordFile || stagedWordFile || (retainedFileUrl && !removeWordAttachment)) && (
                <p className="text-xs text-muted-foreground">{preserveWordLayout ? t.guideEditor.editInWordHint : t.guideEditor.wordAttachmentHint}</p>
              )}
              <input
                ref={wordInputRef}
                type="file"
                disabled={isSaving}
                accept={preserveWordLayout ? '.docx' : '.doc,.docx'}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    if (preserveWordLayout && !/\.docx$/i.test(file.name)) toast.error(t.guideEditor.onlyDocxAllowed)
                    else { draftGenerationRef.current++; setWordFile(file); setStagedWordFile(null); stagedUploadRef.current = null; setRemoveWordAttachment(false) }
                  }
                  e.target.value = ''
                }}
              />
            </div>

            {allTeams.length > 0 && (
              <div className="space-y-2">
                <Label className="flex items-center gap-2">
                  <Buildings size={16} />
                  {t.guideEditor.shareWithTeamsLabel}
                </Label>
                <p className="text-xs text-muted-foreground">{t.guideEditor.shareWithTeamsHint}</p>
                <div className="flex flex-wrap gap-3 rounded-lg border p-3 bg-muted/20">
                  {allTeams.map((team) => (
                    <label key={team.teamId} className="flex items-center gap-2 text-sm cursor-pointer select-none">
                      <Checkbox
                        checked={otherTeamCodes.includes(team.folderName)}
                        onCheckedChange={(checked) => {
                          setOtherTeamCodes((prev) => checked
                            ? [...prev, team.folderName]
                            : prev.filter((code) => code !== team.folderName))
                        }}
                      />
                      {team.folderName}
                    </label>
                  ))}
                </div>
                {otherTeamCodes.length > 0 && (
                  <p className="text-xs font-medium text-accent-foreground bg-accent/10 rounded px-2 py-1 inline-block">
                    {t.guideEditor.sharedWithSummaryPrefix} {otherTeamCodes.join(', ')}
                  </p>
                )}
              </div>
            )}

            {migrated && (
              <div className="space-y-2">
                <Label htmlFor="guide-changenote">{t.guideEditor.versionNoteLabel}</Label>
                <Input
                  id="guide-changenote"
                  value={changeNote}
                  onChange={(e) => setChangeNote(e.target.value)}
                  placeholder={t.guideEditor.versionNotePlaceholder}
                />
              </div>
            )}
          </div>
        </ScrollArea>
        {feedbackPanel && <GuideFeedbackPanel items={feedbackPanel.items} selectedIds={feedbackPanel.selectedIds} onToggle={feedbackPanel.onToggle} />}
        </div>

        <DialogFooter className="px-6 py-4 border-t flex-shrink-0">
          {linkWarnings.length > 0 && <p role="status" className="mr-auto text-xs text-amber-700 dark:text-amber-300">{richLabels.linkWarnings}: {linkWarnings.length}</p>}
          <Button variant="outline" onClick={() => { draftGenerationRef.current++; if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current); cleanupSessionImages(); changeDraft(draftId, null); onOpenChange(false) }} disabled={isSaving || isSavingDraft}>
            {t.common.cancel}
          </Button>
          <Button variant="outline" onClick={() => setPreviewOpen(true)} disabled={isSaving || isSavingDraft} className="gap-2">
            <Eye size={16} />
            {t.guideEditor.preview}
          </Button>
          <Button variant="secondary" onClick={handleSaveDraft} disabled={isSaving} loading={isSavingDraft} className="gap-2">
            <FloppyDisk size={16} />
            {isSavingDraft ? t.guideEditor.saving : t.guideEditor.saveAsDraft}
          </Button>
          <Button onClick={handleSave} disabled={isSavingDraft} loading={isSaving} className="gap-2">
            {isSaving ? t.guideEditor.saving : submitLabel || (migrated ? `${t.guideEditor.saveAsVersionPrefix}${nextVersion}` : t.guideEditor.createGuide)}
          </Button>
        </DialogFooter>
      </DialogContent>

      <GuideViewer
        guide={previewOpen ? buildDraftGuide() : null}
        linkTargets={linkCatalog}
        open={previewOpen}
        onOpenChange={setPreviewOpen}
      />
    </Dialog>
  )
}
