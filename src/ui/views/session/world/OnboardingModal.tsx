import { useState } from "react";

import { Room, RoomBeingCreated } from "../../../../matrix";
import "./OnboardingModal.css";
import { Button } from "../../../atoms/button/Button";
import { Text } from "../../../atoms/text/Text";
import { Content } from "../../../atoms/content/Content";
import { Header } from "../../../atoms/header/Header";
import { Footer } from "../../../atoms/footer/Footer";
import { Scroll } from "../../../atoms/scroll/Scroll";
import { HeaderTitle } from "../../../atoms/header/HeaderTitle";
import { Avatar } from "../../../atoms/avatar/Avatar";
import { getAvatarHttpUrl, getIdentifierColorNumber } from "../../../utils/avatar";
import { useMatrix } from "../../../hooks/useMatrix";
import { PaginationDot } from "../../../atoms/pagination/PaginationDot";
import { ShortcutUI } from "./ShortcutUI";
import { Modal } from "../../../atoms/modal/Modal";

interface OnboardingModalProps {
  open: boolean;
  requestClose: () => void;
  world: Room | RoomBeingCreated;
}

export function OnboardingModal({ open, world, requestClose }: OnboardingModalProps) {
  const { platform } = useMatrix(true);
  const [screenNo, setScreenNo] = useState(1);
  const lastScreenNo = 2;

  return (
    <Modal open={open} className="OnboardingModal" size="sm">
      <Content
        top={<Header center={<HeaderTitle>{screenNo === 1 ? "Get Started" : "Controls"}</HeaderTitle>} />}
        children={
          <div className="OnboardingModal__content">
            {screenNo === 1 && (
              <div className="OnboardingModal__screen1 flex flex-column justify-center items-center gap-sm text-center">
                <Avatar
                  name={world.name || "Home World"}
                  size="xl"
                  shape="circle"
                  className="shrink-0"
                  bgColor={`var(--usercolor${getIdentifierColorNumber(world.id)})`}
                  imageSrc={
                    world.avatarUrl ? getAvatarHttpUrl(world.avatarUrl, 50, platform, world.mediaRepository) : undefined
                  }
                />
                <Text variant="h2" weight="semi-bold">
                  Welcome to your home world
                </Text>
                <Text>This is your own private space, and you can always get back to it from the overlay.</Text>
                <Text>
                  Pick an avatar from the pedestals, grab the water gun, take a seat by the campfire, or click the
                  mirror to see yourself. Your other worlds are in the overlay too.
                </Text>
                <Text>Have fun exploring Buzzar!</Text>
              </div>
            )}
            {screenNo === 2 && (
              <Scroll type="hover">
                <ShortcutUI />
              </Scroll>
            )}
          </div>
        }
        bottom={
          <Footer
            left={
              screenNo > 1 ? (
                <Button onClick={() => setScreenNo(screenNo - 1)} fill="outline">
                  Back
                </Button>
              ) : (
                <></>
              )
            }
            center={<PaginationDot max={lastScreenNo} value={screenNo} />}
            right={
              <>
                {lastScreenNo === screenNo && <Button onClick={requestClose}>Finish</Button>}
                {screenNo < lastScreenNo && <Button onClick={() => setScreenNo(screenNo + 1)}>Next</Button>}
              </>
            }
          />
        }
      />
    </Modal>
  );
}
