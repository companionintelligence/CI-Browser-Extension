import { useState } from "react";
import { Check, Save } from "@ci/shadcn/icons";
import { checkTypedAddress } from "@/lib/memoryAddress";
import { isSignedIn } from "@/services/selfHostedMemory";
import { parseUrl } from "@/utils";
import { copy } from "../copy";
import { useRouter } from "../routes";
import { useCiState } from "../hooks/useCiState";
import { useConnectMemory } from "../hooks/useConnectMemory";
import { MemoryAddressField } from "../components/MemoryAddressField";
import { SectionCard } from "../components/SectionCard";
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

      <SectionCard>
        <MemoryAddressField
          id="memory-address"
          value={draft}
          invalid={invalid}
          helper={copy.manual.helper}
          onChange={(address) => {
            setDraft(address);
            setSavedAddress(null);
            setDeniedHost(null);
          }}
          onSave={save}
        />
      </SectionCard>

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
            <Check aria-hidden="true" strokeWidth={1.75} />
            {copy.memoryAddress.done}
          </BrandButton>
        </>
      ) : (
        <BrandButton className="w-full" onClick={save}>
          <Save aria-hidden="true" strokeWidth={1.75} />
          {copy.settings.saveAddress}
        </BrandButton>
      )}
    </PopupShell>
  );
}
