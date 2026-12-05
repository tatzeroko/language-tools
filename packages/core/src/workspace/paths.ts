/** All paths in this package are absolute and use forward slashes. */
export function normalizePath(value: string): string {
	const slashed = value.replace(/\\/g, "/");
	const trimmed = slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;

	// Windows drive letters arrive in either case depending on the client.
	return /^[A-Z]:/.test(trimmed)
		? trimmed[0].toLowerCase() + trimmed.slice(1)
		: trimmed;
}

/** True when `child` equals `parent` or lies beneath it. */
export function isInside(child: string, parent: string): boolean {
	return (
		child === parent ||
		child.startsWith(parent.endsWith("/") ? parent : `${parent}/`)
	);
}
