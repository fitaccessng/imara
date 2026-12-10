import type { CV } from "@techstark/opencv-js";

type OpenCvRuntime = CV & { onRuntimeInitialized?: () => void };
type OpenCvFactory = OpenCvRuntime | Promise<OpenCvRuntime>;

function isOpenCvFactory(value: unknown): value is OpenCvFactory {
  if (value instanceof Promise) return true;
  return typeof value === "object" && value !== null
    && ("Mat" in value || "onRuntimeInitialized" in value);
}

let openCvPromise: Promise<OpenCvRuntime> | undefined;

function getOpenCv(): Promise<OpenCvRuntime> {
  openCvPromise ??= import("@techstark/opencv-js").then(async (loaded) => {
    const bootstrap = loaded as unknown as Record<string, unknown>;
    const candidates = Object.values(bootstrap).flatMap((value) => {
      if (typeof value === "object" && value !== null && "default" in value) {
        return [value.default];
      }
      return [value];
    });
    const factory = candidates.find(isOpenCvFactory);
    if (!factory) throw new Error("OpenCV could not be loaded in this browser.");
    const runtime = factory instanceof Promise ? await factory : factory;
    if (runtime.Mat) return runtime;
    return new Promise<OpenCvRuntime>((resolve) => {
      const onReady = runtime.onRuntimeInitialized;
      runtime.onRuntimeInitialized = () => {
        onReady?.();
        resolve(runtime);
      };
    });
  });
  return openCvPromise;
}

type Point = { x: number; y: number };

function orderCorners(points: Point[]): [Point, Point, Point, Point] {
  const sums = points.map((point) => point.x + point.y);
  const differences = points.map((point) => point.y - point.x);
  const topLeft = points[sums.indexOf(Math.min(...sums))];
  const bottomRight = points[sums.indexOf(Math.max(...sums))];
  const topRight = points[differences.indexOf(Math.min(...differences))];
  const bottomLeft = points[differences.indexOf(Math.max(...differences))];
  if (!topLeft || !topRight || !bottomRight || !bottomLeft) {
    throw new Error("Document corners could not be ordered.");
  }
  return [topLeft, topRight, bottomRight, bottomLeft];
}

function findDocumentCorners(cv: OpenCvRuntime, source: InstanceType<CV["Mat"]>): Point[] | null {
  const gray = new cv.Mat();
  const softened = new cv.Mat();
  const edges = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  let largestArea = 0;
  let corners: Point[] | null = null;

  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, softened, new cv.Size(5, 5), 0);
    cv.Canny(softened, edges, 50, 150);
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    for (let index = 0; index < contours.size(); index += 1) {
      const contour = contours.get(index);
      const polygon = new cv.Mat();
      try {
        const area = cv.contourArea(contour);
        if (area <= largestArea) continue;
        cv.approxPolyDP(contour, polygon, cv.arcLength(contour, true) * 0.02, true);
        if (polygon.rows !== 4 || area < source.rows * source.cols * 0.12) continue;
        const values = polygon.data32S;
        if (values.length < 8) continue;
        corners = orderCorners([
          { x: values[0], y: values[1] },
          { x: values[2], y: values[3] },
          { x: values[4], y: values[5] },
          { x: values[6], y: values[7] },
        ]);
        largestArea = area;
      } finally {
        polygon.delete();
        contour.delete();
      }
    }
    return corners;
  } finally {
    gray.delete();
    softened.delete();
    edges.delete();
    contours.delete();
    hierarchy.delete();
  }
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The enhanced scan could not be exported."))),
      "image/jpeg",
      0.92,
    );
  });
}

export async function enhanceScanImage(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    bitmap.close();
    throw new Error("Your browser could not prepare this image for enhancement.");
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const cv = await getOpenCv();
  const source = cv.matFromImageData(context.getImageData(0, 0, canvas.width, canvas.height));
  const warped = new cv.Mat();
  const gray = new cv.Mat();
  const background = new cv.Mat();
  const corrected = new cv.Mat();
  const contrasted = new cv.Mat();
  const softened = new cv.Mat();
  const sharpened = new cv.Mat();
  const output = new cv.Mat();
  let transform: InstanceType<CV["Mat"]> | undefined;
  let sourceCorners: InstanceType<CV["Mat"]> | undefined;
  let targetCorners: InstanceType<CV["Mat"]> | undefined;
  try {
    const corners = findDocumentCorners(cv, source);
    if (corners) {
      const [topLeft, topRight, bottomRight, bottomLeft] = corners;
      const width = Math.max(
        Math.hypot(bottomRight.x - bottomLeft.x, bottomRight.y - bottomLeft.y),
        Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y),
      );
      const height = Math.max(
        Math.hypot(topRight.x - bottomRight.x, topRight.y - bottomRight.y),
        Math.hypot(topLeft.x - bottomLeft.x, topLeft.y - bottomLeft.y),
      );
      const outputWidth = Math.max(1, Math.round(width));
      const outputHeight = Math.max(1, Math.round(height));
      sourceCorners = cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap(({ x, y }) => [x, y]));
      targetCorners = cv.matFromArray(4, 1, cv.CV_32FC2, [
        0, 0, outputWidth - 1, 0, outputWidth - 1, outputHeight - 1, 0, outputHeight - 1,
      ]);
      transform = cv.getPerspectiveTransform(sourceCorners, targetCorners);
      cv.warpPerspective(
        source,
        warped,
        transform,
        new cv.Size(outputWidth, outputHeight),
        cv.INTER_CUBIC,
        cv.BORDER_REPLICATE,
      );
    } else {
      source.copyTo(warped);
    }

    cv.cvtColor(warped, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, background, new cv.Size(0, 0), 25);
    cv.divide(gray, background, corrected, 255);
    cv.equalizeHist(corrected, contrasted);
    cv.GaussianBlur(contrasted, softened, new cv.Size(0, 0), 1.1);
    cv.addWeighted(contrasted, 1.35, softened, -0.35, 0, sharpened);
    cv.cvtColor(sharpened, output, cv.COLOR_GRAY2RGBA);
    canvas.width = output.cols;
    canvas.height = output.rows;
    cv.imshow(canvas, output);
    return await canvasBlob(canvas);
  } finally {
    source.delete();
    warped.delete();
    gray.delete();
    background.delete();
    corrected.delete();
    contrasted.delete();
    softened.delete();
    sharpened.delete();
    output.delete();
    transform?.delete();
    sourceCorners?.delete();
    targetCorners?.delete();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function rotateScanImage(file: Blob, direction: -1 | 1): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.height;
  canvas.height = bitmap.width;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Your browser could not rotate this scan.");
  }
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((direction * Math.PI) / 2);
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  bitmap.close();
  return canvasBlob(canvas);
}
