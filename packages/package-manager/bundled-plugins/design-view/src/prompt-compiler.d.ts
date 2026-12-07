export interface DesignImageArtifact {
    readonly sha256: string;
    readonly size: number;
    readonly mime: string;
}
export interface DesignImageItem {
    readonly id: string;
    readonly name: string;
    readonly savedPath?: string | undefined;
    readonly laneId: string;
    readonly artifact: DesignImageArtifact;
    readonly seq?: number | undefined;
}
export interface DesignAnnotation {
    readonly id: number;
    readonly kind: 'pin' | 'box';
    readonly x: number;
    readonly y: number;
    readonly w?: number | undefined;
    readonly h?: number | undefined;
    readonly note: string;
}
export interface DesignReferenceImage {
    readonly id: string;
    readonly source: 'session' | 'upload';
    readonly name: string;
    readonly savedPath?: string | undefined;
    readonly mimeType: string;
    readonly base64?: string | undefined;
    readonly previewUrl?: string | undefined;
    readonly artifactSha256?: string | undefined;
}
export type DesignPromptBlock = {
    readonly type: 'text';
    readonly text: string;
} | {
    readonly type: 'image';
    readonly data: string;
    readonly mimeType: string;
};
/** Compile spatial canvas annotations, notes, and optional references into structured ContentBlocks for the main agent. */
export declare function compileDesignEditPrompt(input: {
    readonly target: DesignImageItem;
    readonly annotations: readonly DesignAnnotation[];
    readonly overallNote?: string | undefined;
    readonly references?: readonly DesignReferenceImage[] | undefined;
    readonly annotatedPreview?: {
        readonly base64: string;
        readonly mimeType: string;
    } | undefined;
    readonly locale?: string | undefined;
}): DesignPromptBlock[];
export declare function readCanvasThemeColors(element: Element): {
    readonly accent: string;
    readonly ink: string;
    readonly badgeText: string;
};
export declare function drawAnnotationsOnContext(ctx: CanvasRenderingContext2D, width: number, height: number, annotations: readonly DesignAnnotation[], colors: {
    readonly accent: string;
    readonly ink: string;
    readonly badgeText: string;
}, activeId?: number): void;
/** Render an offscreen annotated preview image (scaled <= maxEdge JPEG) for spatial grounding. */
export declare function compositeAnnotatedImage(image: HTMLImageElement, annotations: readonly DesignAnnotation[], colors: {
    readonly accent: string;
    readonly ink: string;
    readonly badgeText: string;
}, maxEdge?: number): {
    readonly base64: string;
    readonly mimeType: 'image/jpeg';
} | undefined;
/** Encode an uploaded File into a bounded <= 1536px JPEG/PNG base64 block for prompt submission. */
export declare function encodeUploadedImage(file: File, maxEdge?: number): Promise<{
    readonly base64: string;
    readonly mimeType: string;
    readonly previewUrl: string;
}>;
