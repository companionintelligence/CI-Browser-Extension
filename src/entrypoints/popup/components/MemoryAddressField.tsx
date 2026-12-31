import { Field, Input } from "@ci/shadcn";
import { Link2 } from "@ci/shadcn/icons";
import { copy } from "../copy";

/** Use the whole row for the URL, even in the narrow browser action panel. */
export function MemoryAddressField({
  id,
  value,
  invalid,
  onChange,
  onSave,
  helper,
}: {
  id: string;
  value: string;
  invalid: boolean;
  onChange: (address: string) => void;
  onSave: () => void;
  helper?: string;
}) {
  const descriptionId = `${id}-help`;

  return (
    <Field>
      <Field.Label
        htmlFor={id}
        className="flex items-center gap-ci-icon-gap text-sm font-semibold"
      >
        <Link2
          aria-hidden="true"
          className="size-ci-icon-size text-primary"
          strokeWidth={1.75}
        />
        {copy.manual.label}
      </Field.Label>
      <Input
        id={id}
        inputMode="url"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            onSave();
          }
        }}
        className="popup-hit text-sm"
        placeholder={copy.manual.placeholder}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid || helper ? descriptionId : undefined}
      />
      {invalid ? (
        <Field.Error id={descriptionId} className="text-xs">
          {copy.manual.invalid}
        </Field.Error>
      ) : helper ? (
        <Field.Description id={descriptionId} className="text-xs">
          {helper}
        </Field.Description>
      ) : null}
    </Field>
  );
}
