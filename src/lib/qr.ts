/**
 * Real QR matrix generator backed by the `qrcode` package.
 * Pure TypeScript module with no React Native imports so it can be
 * tested directly in Node as well as rendered in React Native.
 */
import QRCode from "qrcode";

export type QrErrorCorrectionLevel = "L" | "M" | "Q" | "H";

export interface QrMatrix {
  size: number;
  cells: boolean[][];
}

export function generateQrMatrix(
  value: string,
  errorCorrectionLevel: QrErrorCorrectionLevel = "M",
): QrMatrix {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error("QR value must be a non-empty string.");
  }
  const qr = QRCode.create(trimmed, { errorCorrectionLevel });
  const size = qr.modules.size;
  const cells: boolean[][] = [];
  for (let row = 0; row < size; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < size; col += 1) {
      line.push(qr.modules.get(row, col) === 1);
    }
    cells.push(line);
  }
  return { size, cells };
}
