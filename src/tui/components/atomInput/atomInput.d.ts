export interface AtomInputProps {
  value: string;
  /** Shown instead of the value while it is empty. */
  placeholder?: string | undefined;
  /** Keys are read only while this is true: one input owns the keyboard. */
  focus?: boolean | undefined;
  onChange(value: string): void;
  onSubmit(value: string): void;
}
