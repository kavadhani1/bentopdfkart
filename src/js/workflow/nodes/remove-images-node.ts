import { ClassicPreset } from 'rete';
import { BaseWorkflowNode } from './base-node';
import { pdfSocket } from '../sockets';
import type { SocketData } from '../types';
import { requirePdfInput, processBatch } from '../types';
import { loadPdfDocument } from '../../utils/load-pdf-document.js';
import { removeImagesFromPdf } from '../../utils/remove-images.js';

export class RemoveImagesNode extends BaseWorkflowNode {
  readonly category = 'Optimize & Repair' as const;
  readonly icon = 'ph-image-broken';
  readonly description = 'Strip embedded images while keeping text & vectors';

  constructor() {
    super('Remove Images');
    this.addInput('pdf', new ClassicPreset.Input(pdfSocket, 'PDF'));
    this.addOutput('pdf', new ClassicPreset.Output(pdfSocket, 'Text-Only PDF'));
    this.addControl(
      'removeFormXObjects',
      new ClassicPreset.InputControl('text', { initial: 'true' })
    );
    this.addControl(
      'removeThumbnails',
      new ClassicPreset.InputControl('text', { initial: 'true' })
    );
  }

  private getBool(key: string, fallback: string): boolean {
    const ctrl = this.controls[key] as
      | ClassicPreset.InputControl<'text'>
      | undefined;
    return (ctrl?.value ?? fallback) === 'true';
  }

  async data(
    inputs: Record<string, SocketData[]>
  ): Promise<Record<string, SocketData>> {
    const pdfInputs = requirePdfInput(inputs, 'Remove Images');
    const removeFormXObjects = this.getBool('removeFormXObjects', 'true');
    const removeThumbnails = this.getBool('removeThumbnails', 'true');

    return {
      pdf: await processBatch(pdfInputs, async (input) => {
        const result = await removeImagesFromPdf(input.bytes, {
          removePageXObjects: true,
          removeFormXObjects,
          removeThumbnails,
        });
        const document = await loadPdfDocument(result.bytes);
        return {
          type: 'pdf',
          document,
          bytes: result.bytes,
          filename: input.filename.replace(/\.pdf$/i, '_no_images.pdf'),
        };
      }),
    };
  }
}
