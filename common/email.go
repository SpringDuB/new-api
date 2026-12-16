package common

import (
	"bytes"
	"crypto/tls"
	_ "embed"
	"encoding/base64"
	"fmt"
	"html/template"
	"io"
	"mime/multipart"
	"mime/quotedprintable"
	"net/smtp"
	"net/textproto"
	"net/url"
	"slices"
	"strings"
	"time"
)

func generateMessageID() (string, error) {
	split := strings.Split(SMTPFrom, "@")
	if len(split) < 2 {
		return "", fmt.Errorf("invalid SMTP account")
	}
	domain := strings.Split(SMTPFrom, "@")[1]
	return fmt.Sprintf("<%d.%s@%s>", time.Now().UnixNano(), GetRandomString(12), domain), nil
}

func shouldUseSMTPLoginAuth() bool {
	if SMTPForceAuthLogin {
		return true
	}
	return isOutlookServer(SMTPAccount) || slices.Contains(EmailLoginAuthServerList, SMTPServer)
}

func getSMTPAuth() smtp.Auth {
	return AutoSMTPAuth(SMTPAccount, SMTPToken)
}

func shouldAuthenticateSMTP() bool {
	return SMTPAccount != "" && SMTPToken != ""
}

func smtpTLSConfig() *tls.Config {
	return &tls.Config{
		ServerName:         SMTPServer,
		InsecureSkipVerify: SMTPInsecureSkipVerify, // #nosec G402 -- admin-controlled SMTP compatibility option.
	}
}

func newSMTPClient(addr string) (*smtp.Client, error) {
	if SMTPSSLEnabled || (SMTPPort == 465 && !SMTPStartTLSEnabled) {
		conn, err := tls.Dial("tcp", addr, smtpTLSConfig())
		if err != nil {
			return nil, err
		}
		client, err := smtp.NewClient(conn, SMTPServer)
		if err != nil {
			_ = conn.Close()
			return nil, err
		}
		return client, nil
	}

	client, err := smtp.Dial(addr)
	if err != nil {
		return nil, err
	}

	if SMTPStartTLSEnabled {
		startTLSSupported, _ := client.Extension("STARTTLS")
		if !startTLSSupported {
			_ = client.Close()
			return nil, fmt.Errorf("SMTP server does not support STARTTLS")
		}
		if err := client.StartTLS(smtpTLSConfig()); err != nil {
			_ = client.Close()
			return nil, err
		}
	}

	return client, nil
}

//go:embed email_logo.png
var stolasEmailLogo []byte

const stolasEmailLogoContentID = "stolas-brand-lockup"

const brandedEmailTemplate = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{.SystemName}}</title>
  <style>
    @media only screen and (max-width: 600px) {
      .email-shell { width: 100% !important; }
      .email-gutter { padding: 18px 12px !important; }
      .email-content { padding: 28px 24px !important; }
      .email-brand { padding: 22px 24px !important; }
      .email-features { padding: 15px 18px !important; }
      .email-footnote { padding-left: 18px !important; padding-right: 18px !important; }
    }
    .email-copy { color: #30343a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; font-size: 16px; line-height: 1.75; }
    .email-copy p { margin: 0 0 17px; }
    .email-copy p:last-child { margin-bottom: 0; }
    .email-copy strong { display: inline-block; padding: 4px 12px; border: 1px solid #efd2bd; border-radius: 7px; background: #fff7f1; color: #a84e1b; font-size: 25px; line-height: 1.35; letter-spacing: 0.14em; }
    .email-copy a { color: #a84e1b; font-weight: 600; text-decoration: underline; }
  </style>
</head>
<body style="margin:0; padding:0; background-color:#f4f5f6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%; background-color:#f4f5f6;">
    <tr><td align="center" class="email-gutter" style="padding:36px 20px;">
      <table role="presentation" class="email-shell" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px;">
        <tr><td style="border:1px solid #e7e8e9; border-radius:12px; background-color:#ffffff;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;">
            <tr><td style="height:3px; border-radius:12px 12px 0 0; background-color:#c86b32; font-size:0; line-height:0;">&nbsp;</td></tr>
            <tr><td class="email-brand" style="padding:25px 36px 22px; border-bottom:1px solid #eff0f1;">
              {{if .LogoURL}}
              <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
                <td valign="middle" style="padding-right:12px;"><img src="{{.LogoURL}}" alt="" width="40" height="40" style="display:block; width:40px; height:40px; border:0; object-fit:contain;"></td>
                <td valign="middle" style="color:#292d32; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; font-size:17px; font-weight:650;">{{.SystemName}}</td>
              </tr></table>
              {{else}}
              <img src="cid:{{.LogoCID}}" alt="{{.SystemName}}" width="154" height="42" style="display:block; width:154px; height:42px; border:0;">
              {{end}}
            </td></tr>
            <tr><td class="email-content" style="padding:37px 36px;">
              <div class="email-copy">{{.Content}}</div>
            </td></tr>
            <tr><td class="email-features" style="padding:16px 28px; border-top:1px solid #eff0f1; background-color:#fbfbfa; color:#73777c; font-family:Arial, sans-serif; font-size:10px; font-weight:600; letter-spacing:0.09em; text-align:center;">
              ONE API&nbsp;&nbsp; · &nbsp;&nbsp;40+ AI PROVIDERS&nbsp;&nbsp; · &nbsp;&nbsp;USAGE CONTROL
            </td></tr>
          </table>
        </td></tr>
        <tr><td class="email-footnote" style="padding:17px 36px 0; color:#858a90; font-family:Arial, sans-serif; font-size:11px; line-height:1.6; text-align:center;">
          This message was sent by {{.SystemName}}. Please do not reply directly to this email.
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`

var emailTemplate = template.Must(template.New("email").Parse(brandedEmailTemplate))

func renderBrandedEmail(content string) (string, bool) {
	logoURL := ""
	if parsed, err := url.Parse(strings.TrimSpace(Logo)); err == nil && parsed.Host != "" && (strings.EqualFold(parsed.Scheme, "https") || strings.EqualFold(parsed.Scheme, "http")) {
		logoURL = parsed.String()
	}

	var rendered strings.Builder
	_ = emailTemplate.Execute(&rendered, struct {
		SystemName string
		LogoURL    string
		LogoCID    string
		Content    template.HTML
	}{SystemName: SystemName, LogoURL: logoURL, LogoCID: stolasEmailLogoContentID, Content: template.HTML(content)})
	return rendered.String(), logoURL == ""
}

func writeMIMEBase64Part(part io.Writer, content []byte) error {
	encoded := base64.StdEncoding.EncodeToString(content)
	for len(encoded) > 0 {
		lineLength := min(76, len(encoded))
		if _, err := io.WriteString(part, encoded[:lineLength]+"\r\n"); err != nil {
			return err
		}
		encoded = encoded[lineLength:]
	}
	return nil
}

func SendEmail(subject string, receiver string, content string) error {
	content, includeInlineLogo := renderBrandedEmail(content)
	OptionMapRWMutex.RLock()
	provider := OptionMap["EmailProvider"]
	resendKey := OptionMap["ResendApiKey"]
	resendFrom := OptionMap["ResendFrom"]
	OptionMapRWMutex.RUnlock()
	// One selector controls delivery. Never fall back to a second provider:
	// a failed response does not prove that the first provider did not send.
	switch provider {
	case "resend":
		return sendResendEmail(resendKey, resendFrom, subject, receiver, content, includeInlineLogo)
	case "", "smtp": // Preserve existing installations without a selector.
	default:
		return NewMessage("Email sending method must be SMTP or Resend")
	}
	if SMTPFrom == "" { // for compatibility
		SMTPFrom = SMTPAccount
	}
	id, err2 := generateMessageID()
	if err2 != nil {
		return err2
	}
	if SMTPServer == "" && SMTPAccount == "" {
		return NewMessage("SMTP server is not configured")
	}
	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	var mail bytes.Buffer
	fmt.Fprintf(&mail, "To: %s\r\nFrom: %s <%s>\r\nSubject: %s\r\nDate: %s\r\nMessage-ID: %s\r\nMIME-Version: 1.0\r\n",
		receiver, SystemName, SMTPFrom, encodedSubject, time.Now().Format(time.RFC1123Z), id)
	if includeInlineLogo {
		multipartWriter := multipart.NewWriter(&mail)
		fmt.Fprintf(&mail, "Content-Type: multipart/related; type=\"text/html\"; boundary=\"%s\"\r\n\r\n", multipartWriter.Boundary())
		htmlHeader := make(textproto.MIMEHeader)
		htmlHeader.Set("Content-Type", "text/html; charset=UTF-8")
		htmlHeader.Set("Content-Transfer-Encoding", "quoted-printable")
		htmlPart, err := multipartWriter.CreatePart(htmlHeader)
		if err != nil {
			return err
		}
		htmlEncoder := quotedprintable.NewWriter(htmlPart)
		if _, err := io.WriteString(htmlEncoder, content); err != nil {
			return err
		}
		if err := htmlEncoder.Close(); err != nil {
			return err
		}
		logoHeader := make(textproto.MIMEHeader)
		logoHeader.Set("Content-Type", "image/png; name=\"stolas-brand-lockup.png\"")
		logoHeader.Set("Content-Transfer-Encoding", "base64")
		logoHeader.Set("Content-ID", "<"+stolasEmailLogoContentID+">")
		logoHeader.Set("Content-Disposition", "inline; filename=\"stolas-brand-lockup.png\"")
		logoPart, err := multipartWriter.CreatePart(logoHeader)
		if err != nil {
			return err
		}
		if err := writeMIMEBase64Part(logoPart, stolasEmailLogo); err != nil {
			return err
		}
		if err := multipartWriter.Close(); err != nil {
			return err
		}
	} else {
		fmt.Fprintf(&mail, "Content-Type: text/html; charset=UTF-8\r\n\r\n%s\r\n", content)
	}
	auth := getSMTPAuth()
	addr := fmt.Sprintf("%s:%d", SMTPServer, SMTPPort)
	to := strings.Split(receiver, ";")
	var err error
	client, err := newSMTPClient(addr)
	if err != nil {
		return err
	}
	defer client.Close()
	if shouldAuthenticateSMTP() {
		if err = client.Auth(auth); err != nil {
			return err
		}
	}
	if err = client.Mail(SMTPFrom); err != nil {
		return err
	}
	for _, receiver := range to {
		if err = client.Rcpt(receiver); err != nil {
			return err
		}
	}
	w, err := client.Data()
	if err != nil {
		return err
	}
	_, err = w.Write(mail.Bytes())
	if err != nil {
		return err
	}
	err = w.Close()
	if err != nil {
		return err
	}
	err = client.Quit()
	if err != nil {
		SysError(LogText("failed to send email to %s: %v", receiver, err))
	}
	return err
}
