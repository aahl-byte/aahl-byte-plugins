// The typed arguments the App tools take: snapshot refs, app paths, keys and journey names.
import { z } from "zod";

/** An element ref from App_Snapshot, such as e27. */
export const elementRef = (description) => z.string().regex(/^[A-Za-z0-9]+$/, "must be a ref from App_Snapshot, such as e27").describe(description);

/** A path on the app, such as /history?status=open; never another origin. */
export const appPath = (description) => z.string().regex(/^\/(?!\/)\S*$/, "must be a path on the app starting with /, such as /history").describe(description);

/** A key or chord, such as Enter, ArrowLeft or Shift+Tab. */
export const keyName = (description) => z.string().regex(/^[A-Za-z0-9]+(\+[A-Za-z0-9]+)*$/, "must be a key such as Enter or Shift+Tab").describe(description);

/** A journey's name in the project's journeys folder. */
export const journeyName = (description) => z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "must be a journey's name, such as history-filter").describe(description);
