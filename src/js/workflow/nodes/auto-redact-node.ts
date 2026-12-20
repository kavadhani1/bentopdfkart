import { ClassicPreset } from 'rete';
import { BaseWorkflowNode } from './base-node';
import { pdfSocket } from '../sockets';
import type { SocketData } from '../types';
import { requirePdfInput, processBatch } from '../types';
import { loadPdfDocument } from '../../utils/load-pdf-document.js';
import {
  applyAutoRedactions,
  compileRedactionRules,
  findAutoRedactionMatches,
  type RedactionPresetId,
} from '../../utils/auto-redact.js';

export class AutoRedactNode extends BaseWorkflowNode {
  readonly category = 'Secure PDF' as const;
  readonly icon = 'ph-eye-closed';
  readonly description = 'Auto-redact PII, keywords, and regex offline';

  constructor() {
    super('Auto-Redact');
    this.addInput('pdf', new ClassicPreset.Input(pdfSocket, 'PDF'));
    this.addOutput('pdf', new ClassicPreset.Output(pdfSocket, 'Redacted PDF'));
    this.addControl(
      'redactEmails',
      new ClassicPreset.InputControl('text', { initial: 'true' })
    );
    this.addControl(
      'redactPhones',
      new ClassicPreset.InputControl('text', { initial: 'false' })
    );
    this.addControl(
      'redactSsn',
      new ClassicPreset.InputControl('text', { initial: 'false' })
    );
    this.addControl(
      'keywords',
      new ClassicPreset.InputControl('text', { initial: '' })
    );
    this.addControl(
      'customRegex',
      new ClassicPreset.InputControl('text', { initial: '' })
    );
    this.addControl(
      'redactApplyMode',
      new ClassicPreset.InputControl('text', { initial: 'permanent-raster' })
    );
    this.addControl(
      'fillColor',
      new ClassicPreset.InputControl('text', { initial: '#000000' })
    );
  }

  private getText(key: string, fallback: string): string {
    const ctrl = this.controls[key] as
      | ClassicPreset.InputControl<'text'>
      | undefined;
    return ctrl?.value ?? fallback;
  }

  async data(
    inputs: Record<string, SocketData[]>
  ): Promise<Record<string, SocketData>> {
    const pdfInputs = requirePdfInput(inputs, 'Auto-Redact');

    const presets: RedactionPresetId[] = [];
    if (this.getText('redactEmails', 'true') === 'true') presets.push('email');
    if (this.getText('redactPhones', 'false') === 'true') presets.push('phone');
    if (this.getText('redactSsn', 'false') === 'true') presets.push('ssn');

    const keywords = this.getText('keywords', '')
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const customRegex = this.getText('customRegex', '').trim();
    const applyMode =
      this.getText('redactApplyMode', 'permanent-raster') === 'vector-overlay'
        ? 'vector-overlay'
        : 'permanent-raster';
    const fillColorHex = this.getText('fillColor', '#000000');

    const rules = compileRedactionRules({
      presets,
      keywords,
      customRegex: customRegex || undefined,
    });

    if (rules.length === 0) {
      throw new Error(
        'Auto-Redact: Enable at least one PII pattern, keyword, or custom regex.'
      );
    }

    return {
      pdf: await processBatch(pdfInputs, async (input) => {
        const matches = await findAutoRedactionMatches(input.bytes, rules);
        if (matches.length === 0) {
          return {
            type: 'pdf',
            document: await loadPdfDocument(input.bytes),
            bytes: input.bytes.slice(),
            filename: input.filename,
          };
        }

        const result = await applyAutoRedactions(input.bytes, matches, {
          mode: applyMode,
          fillColorHex,
          dpi: 200,
          scrubMetadata: true,
        });

        const resultDoc = await loadPdfDocument(result.bytes);
        return {
          type: 'pdf',
          document: resultDoc,
          bytes: result.bytes,
          filename: input.filename.replace(/\.pdf$/i, '_auto_redacted.pdf'),
        };
      }),
    };
  }
}
