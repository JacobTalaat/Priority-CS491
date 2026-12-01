import SwiftUI

// Sign-in screen, shown whenever there is no session in the Keychain. Same
// palette and type feel as the website's login page, in light and dark.
struct LogInView: View {
    @ObservedObject var model: AuthModel

    var body: some View {
        ZStack {
            Theme.background.ignoresSafeArea()

            VStack(spacing: 24) {
                HStack(spacing: 10) {
                    Text("P.")
                        .font(.system(size: 18, weight: .heavy))
                        .foregroundStyle(Color.accentColor)
                        .frame(width: 36, height: 36)
                        .overlay(RoundedRectangle(cornerRadius: 3).stroke(Color.accentColor, lineWidth: 1))
                    Text("PRIORITY")
                        .font(.system(size: 14, weight: .semibold))
                        .tracking(2.2)
                        .foregroundStyle(Theme.foreground)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Priority")

                VStack(alignment: .leading, spacing: 10) {
                    TextField("Email", text: $model.email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .padding(12)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))

                    SecureField("Password", text: $model.password)
                        .textContentType(.password)
                        .autocorrectionDisabled()
                        .padding(12)
                        .background(Theme.surface, in: RoundedRectangle(cornerRadius: 8))

                    Button {
                        Task { await model.signIn() }
                    } label: {
                        HStack {
                            if model.isSigningIn {
                                ProgressView().tint(Theme.onAccent)
                            } else {
                                Text("Log in").font(.body.weight(.semibold))
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(12)
                        .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 8))
                        .foregroundStyle(Theme.onAccent)
                    }
                    .disabled(model.isSigningIn || model.configProblem != nil)
                    .accessibilityLabel("Log in")

                    if let problem = model.configProblem {
                        Text(problem)
                            .font(.footnote)
                            .foregroundStyle(Theme.secondary)
                    } else if let error = model.errorText {
                        Text(error)
                            .font(.footnote)
                            .foregroundStyle(Theme.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityLabel(error)
                    }
                }
                .padding(.horizontal, 4)
            }
            .padding(.horizontal, 32)
        }
    }
}
