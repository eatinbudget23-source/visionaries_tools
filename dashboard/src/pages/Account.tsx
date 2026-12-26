import { changePassword } from "../api.ts";
import { Field, Form, Page } from "../ui.tsx";

export function Account() {
  return (
    <Page title="Change password">
      <div className="sheet pad">
        <Form label="Change password" submit={({ password, again }) => {
          if (password !== again) throw new Error("The two passwords are different.");
          return changePassword(password);
        }}>
          <Field label="New password" hint="At least 12 characters"><input name="password" type="password" autoComplete="new-password" minLength={12} required /></Field>
          <Field label="New password again"><input name="again" type="password" autoComplete="new-password" minLength={12} required /></Field>
        </Form>
      </div>
    </Page>
  );
}
