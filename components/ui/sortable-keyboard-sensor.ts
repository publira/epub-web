import { KeyboardSensor } from "@dnd-kit/core";
import type {
  Activators,
  KeyboardSensorOptions,
  KeyboardSensorProps,
  SensorInstance,
} from "@dnd-kit/core";

interface EventListeners {
  add: (eventName: string, handler: (event: Event) => void) => void;
}

// dnd-kit declares these members private, which a subclass cannot override.
const BaseKeyboardSensor = KeyboardSensor as unknown as {
  new (props: KeyboardSensorProps): SensorInstance & {
    props: KeyboardSensorProps;
    listeners: EventListeners;
    windowListeners: EventListeners;
    // oxlint-disable-next-line typescript/method-signature-style -- TypeScript does not let a method override a property.
    attach(): void;
    handleStart: () => void;
    handleKeyDown: (event: Event) => void;
    handleCancel: (event: Event) => void;
  };
  activators: Activators<KeyboardSensorOptions>;
};

/**
 * A keyboard sensor that follows the keys from the moment it picks an item up.
 *
 * The one of dnd-kit starts listening in a timer, so that the key press that
 * picks the item up does not drop it again. Browsers deliver a key pressed
 * while the pick-up renders before they run that timer, and the key was lost.
 */
export class SortableKeyboardSensor extends BaseKeyboardSensor {
  override attach() {
    this.handleStart();
    this.windowListeners.add("resize", this.handleCancel);
    this.windowListeners.add("visibilitychange", this.handleCancel);
    this.listeners.add("keydown", (event) => {
      if (event !== this.props.event) {
        this.handleKeyDown(event);
      }
    });
  }
}
