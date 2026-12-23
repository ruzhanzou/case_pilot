// Keep the stored title and the actual case key intact for editing and lookup.
export function splitCaseTitle(title: string) {
  const prefix = /^([A-Za-z][\w]{0,11}-\d{1,8})\s+([\s\S]+)$/.exec(title);
  return prefix ? { code: prefix[1], text: prefix[2] } : { code: "", text: title };
}
