"use client";

import { extensions } from "@/extensions/installed";
import { collectionFieldChanges } from "@/lib/collection-fields";
import { useI18n } from "@/lib/i18n";
import { useState } from "react";

type Fields = Record<string, string>;

export function useCollectionFields(scope?: string, original?: Fields) {
  const [draft, setDraft] = useState<{ scope?: string; values: Fields }>();
  const values = draft && draft.scope === scope ? draft.values : original ?? {};
  return {
    inputs: { values, onChange: (values: Fields) => setDraft({ scope, values }) },
    changes: collectionFieldChanges(extensions.collectionFields, values, original),
    reset: () => setDraft(undefined),
  };
}

export function CollectionFields({ values, onChange, disabled }: {
  values: Fields;
  onChange: (fields: Fields) => void;
  disabled: boolean;
}) {
  const { locale, pick } = useI18n();
  return extensions.collectionFields.map(({ key, label, placeholder }) => (
    <label key={key} className="collection-field">
      {label[locale]}
      <input type="text" maxLength={200} disabled={disabled}
        placeholder={placeholder?.[locale] ?? pick("Optional", "选填")}
        value={Object.hasOwn(values, key) ? values[key] : ""}
        onChange={event => onChange({ ...values, [key]: event.target.value })} />
    </label>
  ));
}
