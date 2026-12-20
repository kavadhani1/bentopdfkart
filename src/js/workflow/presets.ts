import { WORKFLOW_VERSION, type SerializedWorkflow } from './types';

export interface WorkflowPreset {
  id: string;
  name: string;
  description: string;
  steps: string[];
  badge: string;
  workflow: SerializedWorkflow;
}

export const WORKFLOW_PRESETS: readonly WorkflowPreset[] = [
  {
    id: 'pre-publish-sanitization',
    name: 'Pre-Publish Sanitization',
    description:
      'Sanitizes metadata, scripts, and annotations, flattens forms, compresses pages offline, and downloads a clean share-ready PDF.',
    steps: ['PDF Input', 'Sanitize', 'Flatten', 'Compress', 'Download'],
    badge: 'Security',
    workflow: {
      version: WORKFLOW_VERSION,
      nodes: [
        {
          id: 'p1-input',
          type: 'PDFInputNode',
          position: { x: 60, y: 180 },
          controls: {},
        },
        {
          id: 'p1-sanitize',
          type: 'SanitizeNode',
          position: { x: 400, y: 180 },
          controls: {
            flattenForms: 'true',
            removeMetadata: 'true',
            removeAnnotations: 'true',
            removeJavascript: 'true',
            removeEmbeddedFiles: 'true',
            removeLayers: 'true',
            removeLinks: 'true',
            removeStructureTree: 'true',
            removeMarkInfo: 'true',
            removeFonts: 'false',
          },
        },
        {
          id: 'p1-flatten',
          type: 'FlattenNode',
          position: { x: 740, y: 180 },
          controls: {},
        },
        {
          id: 'p1-compress',
          type: 'CompressNode',
          position: { x: 1080, y: 180 },
          controls: {
            algorithm: 'photon',
            compressionLevel: 'balanced',
          },
        },
        {
          id: 'p1-download',
          type: 'DownloadNode',
          position: { x: 1420, y: 180 },
          controls: { filename: 'sanitized_publish_ready' },
        },
      ],
      connections: [
        {
          id: 'p1-c1',
          source: 'p1-input',
          sourceOutput: 'pdf',
          target: 'p1-sanitize',
          targetInput: 'pdf',
        },
        {
          id: 'p1-c2',
          source: 'p1-sanitize',
          sourceOutput: 'pdf',
          target: 'p1-flatten',
          targetInput: 'pdf',
        },
        {
          id: 'p1-c3',
          source: 'p1-flatten',
          sourceOutput: 'pdf',
          target: 'p1-compress',
          targetInput: 'pdf',
        },
        {
          id: 'p1-c4',
          source: 'p1-compress',
          sourceOutput: 'pdf',
          target: 'p1-download',
          targetInput: 'pdf',
        },
      ],
    },
  },
  {
    id: 'prepare-pdfs-for-email',
    name: 'Prepare PDFs for Email',
    description:
      'Repairs damaged cross-reference tables, strips active scripts and metadata, and compacts pages for easy email delivery.',
    steps: ['PDF Input', 'Repair', 'Sanitize', 'Compress', 'Download'],
    badge: 'Delivery',
    workflow: {
      version: WORKFLOW_VERSION,
      nodes: [
        {
          id: 'p2-input',
          type: 'PDFInputNode',
          position: { x: 60, y: 180 },
          controls: {},
        },
        {
          id: 'p2-repair',
          type: 'RepairNode',
          position: { x: 400, y: 180 },
          controls: {},
        },
        {
          id: 'p2-sanitize',
          type: 'SanitizeNode',
          position: { x: 740, y: 180 },
          controls: {
            flattenForms: 'true',
            removeMetadata: 'true',
            removeAnnotations: 'false',
            removeJavascript: 'true',
            removeEmbeddedFiles: 'true',
            removeLayers: 'false',
            removeLinks: 'false',
            removeStructureTree: 'false',
            removeMarkInfo: 'false',
            removeFonts: 'false',
          },
        },
        {
          id: 'p2-compress',
          type: 'CompressNode',
          position: { x: 1080, y: 180 },
          controls: {
            algorithm: 'photon',
            compressionLevel: 'balanced',
          },
        },
        {
          id: 'p2-download',
          type: 'DownloadNode',
          position: { x: 1420, y: 180 },
          controls: { filename: 'email_ready' },
        },
      ],
      connections: [
        {
          id: 'p2-c1',
          source: 'p2-input',
          sourceOutput: 'pdf',
          target: 'p2-repair',
          targetInput: 'pdf',
        },
        {
          id: 'p2-c2',
          source: 'p2-repair',
          sourceOutput: 'pdf',
          target: 'p2-sanitize',
          targetInput: 'pdf',
        },
        {
          id: 'p2-c3',
          source: 'p2-sanitize',
          sourceOutput: 'pdf',
          target: 'p2-compress',
          targetInput: 'pdf',
        },
        {
          id: 'p2-c4',
          source: 'p2-compress',
          sourceOutput: 'pdf',
          target: 'p2-download',
          targetInput: 'pdf',
        },
      ],
    },
  },
  {
    id: 'auto-redact-pii-and-sanitize',
    name: 'Auto-Redact PII & Strip Metadata',
    description:
      'Automatically burns out Emails, Phone numbers, and SSNs offline, strips hidden metadata/scripts, and downloads the redacted copy.',
    steps: ['PDF Input', 'Auto-Redact', 'Sanitize', 'Download'],
    badge: 'Privacy',
    workflow: {
      version: WORKFLOW_VERSION,
      nodes: [
        {
          id: 'p3-input',
          type: 'PDFInputNode',
          position: { x: 80, y: 180 },
          controls: {},
        },
        {
          id: 'p3-redact',
          type: 'AutoRedactNode',
          position: { x: 430, y: 180 },
          controls: {
            redactEmails: 'true',
            redactPhones: 'true',
            redactSsn: 'true',
            keywords: '',
            customRegex: '',
            redactApplyMode: 'permanent-raster',
            fillColor: '#000000',
          },
        },
        {
          id: 'p3-sanitize',
          type: 'SanitizeNode',
          position: { x: 780, y: 180 },
          controls: {
            flattenForms: 'true',
            removeMetadata: 'true',
            removeAnnotations: 'true',
            removeJavascript: 'true',
            removeEmbeddedFiles: 'true',
            removeLayers: 'true',
            removeLinks: 'true',
            removeStructureTree: 'false',
            removeMarkInfo: 'false',
            removeFonts: 'false',
          },
        },
        {
          id: 'p3-download',
          type: 'DownloadNode',
          position: { x: 1130, y: 180 },
          controls: { filename: 'redacted_sanitized' },
        },
      ],
      connections: [
        {
          id: 'p3-c1',
          source: 'p3-input',
          sourceOutput: 'pdf',
          target: 'p3-redact',
          targetInput: 'pdf',
        },
        {
          id: 'p3-c2',
          source: 'p3-redact',
          sourceOutput: 'pdf',
          target: 'p3-sanitize',
          targetInput: 'pdf',
        },
        {
          id: 'p3-c3',
          source: 'p3-sanitize',
          sourceOutput: 'pdf',
          target: 'p3-download',
          targetInput: 'pdf',
        },
      ],
    },
  },
  {
    id: 'strip-images-text-only',
    name: 'Text-Only Archive (Strip Images)',
    description:
      'Removes heavy embedded images while preserving searchable text and vector layout, then strips hidden metadata.',
    steps: ['PDF Input', 'Remove Images', 'Sanitize', 'Download'],
    badge: 'Lightweight',
    workflow: {
      version: WORKFLOW_VERSION,
      nodes: [
        {
          id: 'p4-input',
          type: 'PDFInputNode',
          position: { x: 80, y: 180 },
          controls: {},
        },
        {
          id: 'p4-strip',
          type: 'RemoveImagesNode',
          position: { x: 430, y: 180 },
          controls: {
            removeFormXObjects: 'true',
            removeThumbnails: 'true',
          },
        },
        {
          id: 'p4-sanitize',
          type: 'SanitizeNode',
          position: { x: 780, y: 180 },
          controls: {
            flattenForms: 'true',
            removeMetadata: 'true',
            removeAnnotations: 'false',
            removeJavascript: 'true',
            removeEmbeddedFiles: 'true',
            removeLayers: 'false',
            removeLinks: 'false',
            removeStructureTree: 'false',
            removeMarkInfo: 'false',
            removeFonts: 'false',
          },
        },
        {
          id: 'p4-download',
          type: 'DownloadNode',
          position: { x: 1130, y: 180 },
          controls: { filename: 'text_only_archive' },
        },
      ],
      connections: [
        {
          id: 'p4-c1',
          source: 'p4-input',
          sourceOutput: 'pdf',
          target: 'p4-strip',
          targetInput: 'pdf',
        },
        {
          id: 'p4-c2',
          source: 'p4-strip',
          sourceOutput: 'pdf',
          target: 'p4-sanitize',
          targetInput: 'pdf',
        },
        {
          id: 'p4-c3',
          source: 'p4-sanitize',
          sourceOutput: 'pdf',
          target: 'p4-download',
          targetInput: 'pdf',
        },
      ],
    },
  },
  {
    id: 'rotate-and-normalize-a4',
    name: 'Rotate & Standardize Scans (A4)',
    description:
      'Rotates landscape/sideways scans, standardizes all pages uniformly to A4 with 92% print margins, and downloads.',
    steps: ['PDF Input', 'Rotate', 'Fix Page Size', 'Download'],
    badge: 'Layout',
    workflow: {
      version: WORKFLOW_VERSION,
      nodes: [
        {
          id: 'p5-input',
          type: 'PDFInputNode',
          position: { x: 80, y: 180 },
          controls: {},
        },
        {
          id: 'p5-rotate',
          type: 'RotateNode',
          position: { x: 430, y: 180 },
          controls: { angle: '90' },
        },
        {
          id: 'p5-fixsize',
          type: 'FixPageSizeNode',
          position: { x: 780, y: 180 },
          controls: {
            targetSize: 'A4',
            orientation: 'auto',
            scalingMode: 'fit',
            contentScalePercent: 92,
            backgroundColor: '#ffffff',
          },
        },
        {
          id: 'p5-download',
          type: 'DownloadNode',
          position: { x: 1130, y: 180 },
          controls: { filename: 'normalized_a4' },
        },
      ],
      connections: [
        {
          id: 'p5-c1',
          source: 'p5-input',
          sourceOutput: 'pdf',
          target: 'p5-rotate',
          targetInput: 'pdf',
        },
        {
          id: 'p5-c2',
          source: 'p5-rotate',
          sourceOutput: 'pdf',
          target: 'p5-fixsize',
          targetInput: 'pdf',
        },
        {
          id: 'p5-c3',
          source: 'p5-fixsize',
          sourceOutput: 'pdf',
          target: 'p5-download',
          targetInput: 'pdf',
        },
      ],
    },
  },
];
