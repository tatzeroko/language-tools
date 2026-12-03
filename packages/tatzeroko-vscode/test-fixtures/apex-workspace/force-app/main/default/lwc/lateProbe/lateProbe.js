//@ts-check
// `later` is added to TypedController by a test while this file stays open
// and untouched; its import error must then go away.
import later from "@salesforce/apex/TypedController.later";
import rows from "@salesforce/apex/TypedController.rows";

export const probes = [later, rows];
