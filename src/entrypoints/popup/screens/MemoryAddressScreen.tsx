import { useState } from "react";
import { Field, Input } from "@ci/shadcn";
import { checkTypedAddress } from "@/lib/memoryAddress";
import { isSignedIn } from "@/services/selfHostedMemory";
import { parseUrl } from "@/utils";
import { copy } from "../copy";
import { useRouter } from "../routes";
import { useCiState } from "../hooks/useCiState";
import { useConnectMemory } from "../hooks/useConnectMemory";
import { PopupShell } from "../components/PopupShell";
import { BrandButton } from "../components/BrandButton";
import { Banner } from "../components/Banner";

/**
 * "I run my own Memory": a pushed screen that saves a manual address. It opens
 * from Welcome (before sign-in) and from Connect (when no Memory was found).
 * Saving stays on this screen and says so inline, then "Done" pops back. A
 * toast would not survive the screen change, because the popup's Toaster is
 * part of the screen being left. Sign-in still goes through CI-Portal, so this
 * only chooses where a signed-in browser saves.
 */
export function MemoryAddressScreen() {
  const { pop } = useRouter();
  const ciState = useCiState();
  const { serverURL } = ciState;
  const signedIn = isSignedIn(ciState);
  const { connectAddress } = useConnectMemory();
  const [draft, setDraft] = useState(serverURL);
  const [invalid, setInvalid] = useState(false);
  const [deniedHost, setDeniedHost] = useState<string | null>(null);
  const [savedAddress, setSavedAddress] = useState<string | null>(null);

  const save = () => {
    const address = checkTypedAddress(draft);
    setDeniedHost(null);
    if (!address) {
      setInvalid(true);

      return;
    }

    setInvalid(false);
    // First thing in this click: ask for access to the address.
    connectAddress(address)
      .then((result) => {
        if (result === "saved") {
          setSavedAddress(address);
        } else {
          setDeniedHost(parseUrl(address)?.host ?? address);
        }
      })
      .catch(console.error);
  };

  const savedHost = savedAddress
    ? (parseUrl(savedAddress)?.host ?? savedAddress)
    : null;

  return (
    <PopupShell title={copy.memoryAddress.title} back>
      <p className="text-sm text-muted-foreground">
        {signedIn ? copy.memoryAddress.lead : copy.memoryAddress.leadSignIn}
      </p>

      <Field>
        <Field.Label htmlFor="memory-address" className="text-sm">
          {copy.manual.label}
        </Field.Label>
        <Input
          id="memory-address"
          inputMode="url"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSavedAddress(null);
            setDeniedHost(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              save();
            }
          }}
          className="popup-hit"
          placeholder={copy.manual.placeholder}
          aria-invalid={invalid || undefined}
        />
        {invalid ? (
          <Field.Error className="text-xs">{copy.manual.invalid}</Field.Error>
        ) : (
          <Field.Description className="text-xs">
            {copy.manual.helper}
          </Field.Description>
        )}
      </Field>

      {deniedHost && (
        <Banner tone="warning" className="w-full">
          {copy.manual.denied(deniedHost)}
        </Banner>
      )}

      {savedHost ? (
        <>
          <Banner tone="success" className="w-full">
            {signedIn
              ? copy.pick.connected(savedHost)
              : copy.memoryAddress.savedSignIn}
          </Banner>
          <BrandButton className="w-full" onClick={pop}>
            {copy.memoryAddress.done}
          </BrandButton>
        </>
      ) : (
        <BrandButton className="w-full" onClick={save}>
          {copy.settings.saveAddress}
        </BrandButton>
      )}
    </PopupShell>
  );
}
