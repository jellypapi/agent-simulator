import { HEADER, JPEG, PNG, SCREENSHOT } from "./plugins/agent-simulator/core/wire.ts";

export type Dimensions = { width: number; height: number };
// A single backing store. Frames are decoded outside React, with one in
// flight; drop the bitmap even if the viewer switched tabs during decode.
export class Display {
	#canvas: HTMLCanvasElement;
	#generation = 0;
	#painted: (size: Dimensions) => void;
	#size = "";
	count = 0;
	constructor(canvas: HTMLCanvasElement, painted: (size: Dimensions) => void) {
		this.#canvas = canvas;
		this.#painted = painted;
	}
	clear() {
		this.#generation++;
		this.#size = "";
		this.count = 0;
		this.#canvas.width = 1;
		this.#canvas.height = 1;
	}
	async paint(blob: Blob, rotate: number) {
		const generation = this.#generation;
		const source = await createImageBitmap(blob);
		try {
			if (generation !== this.#generation) return;
			const canvas = this.#canvas;
			const { width: w, height: h } = source;
			const [width, height] = rotate % 2 ? [h, w] : [w, h];
			if (canvas.width !== width || canvas.height !== height) {
				canvas.width = width;
				canvas.height = height;
			}
			const ctx = canvas.getContext("2d", { alpha: false });
			if (!ctx) throw new Error("canvas");
			ctx.setTransform(1, 0, 0, 1, width / 2, height / 2);
			ctx.rotate((rotate * Math.PI) / 2);
			ctx.drawImage(source, -w / 2, -h / 2);
			this.count++;
			const key = `${width}x${height}`;
			if (this.#size !== key) {
				this.#size = key;
				this.#painted({ width, height });
			}
		} finally {
			source.close();
		}
	}
}
export function packet(data: ArrayBuffer) {
	if (data.byteLength <= HEADER) return;
	const view = new DataView(data);
	const tag = view.getUint8(0);
	if (tag !== JPEG && tag !== PNG && tag !== SCREENSHOT) return;
	return {
		tag,
		turn: view.getUint8(1),
		seq: view.getUint32(2),
		blob: new Blob([new Uint8Array(data, HEADER)], { type: tag === JPEG ? "image/jpeg" : "image/png" }),
	};
}
export async function upright(blob: Blob, turn: number): Promise<Blob> {
	if (!turn) return blob;
	const canvas = document.createElement("canvas");
	const display = new Display(canvas, () => {});
	try {
		await display.paint(blob, turn);
		return await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("png"))), "image/png"),
		);
	} finally {
		display.clear();
	}
}
export function download(file: File) {
	const url = URL.createObjectURL(file);
	const link = document.createElement("a");
	link.download = file.name;
	link.href = url;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 3000);
}
