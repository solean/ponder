package ai

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

// CodexCLIProvider drives the Codex CLI using its existing ChatGPT login.
// Discovery re-runs on every status check, like CLIProvider.
type CodexCLIProvider struct {
	cli        *cliLocator
	modelsOnce sync.Once
	models     []ModelOption
}

const codexNotFound = "Codex CLI not found. Install it, run `codex login`, and choose Sign in with ChatGPT to use your OpenAI subscription."

func newCodexCLIProvider(shell *loginShellPath) *CodexCLIProvider {
	return &CodexCLIProvider{cli: newCLILocator("codex", "Codex CLI", codexNotFound, shell)}
}

func (p *CodexCLIProvider) Status(ctx context.Context) ProviderStatus {
	install := p.cli.discover()
	status := ProviderStatus{
		ID:        ProviderOpenAI,
		Name:      "OpenAI (Codex)",
		Installed: install.path != "",
		CLIPath:   install.path,
		Version:   install.version,
		Models:    providerModels(ProviderOpenAI),
		Detail:    install.detail,
	}
	if install.path == "" || install.version == "" {
		return status
	}

	authCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := p.cli.command(authCtx, install.path, "login", "status").CombinedOutput()
	if err != nil {
		detail := truncate(string(out), 300)
		if detail == "" {
			detail = err.Error()
		}
		status.Detail = "Codex is installed but not signed in. Run `codex login` and choose Sign in with ChatGPT."
		if detail != "" && !strings.EqualFold(detail, "not logged in") {
			status.Detail += " Details: " + detail
		}
		return status
	}

	status.Authenticated = true
	status.Available = true
	status.AuthMethod = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(string(out)), "Logged in using "))
	if status.AuthMethod == "" {
		status.AuthMethod = "Codex login"
	}
	status.Detail = "Ready to generate with your existing Codex login."
	status.Models = p.modelOptions(install.path)
	return status
}

type codexModelCatalog struct {
	Models []struct {
		Slug        string `json:"slug"`
		DisplayName string `json:"display_name"`
		Description string `json:"description"`
		Visibility  string `json:"visibility"`
	} `json:"models"`
}

func (p *CodexCLIProvider) modelOptions(cliPath string) []ModelOption {
	p.modelsOnce.Do(func() {
		p.models = providerModels(ProviderOpenAI)
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		out, err := p.cli.command(ctx, cliPath, "debug", "models", "--bundled").Output()
		if err != nil {
			return
		}
		var catalog codexModelCatalog
		if json.Unmarshal(out, &catalog) != nil {
			return
		}
		seen := map[string]bool{DefaultOpenAIModel: true}
		for _, model := range catalog.Models {
			id := strings.TrimSpace(model.Slug)
			if id == "" || seen[id] || (model.Visibility != "" && model.Visibility != "list") {
				continue
			}
			name := strings.TrimSpace(model.DisplayName)
			if name == "" {
				name = id
			}
			p.models = append(p.models, ModelOption{ID: id, Name: name, Description: strings.TrimSpace(model.Description)})
			seen[id] = true
		}
	})
	return append([]ModelOption(nil), p.models...)
}

type codexUsagePayload struct {
	InputTokens           int64 `json:"input_tokens"`
	CachedInputTokens     int64 `json:"cached_input_tokens"`
	CacheWriteInputTokens int64 `json:"cache_write_input_tokens"`
	OutputTokens          int64 `json:"output_tokens"`
	ReasoningOutputTokens int64 `json:"reasoning_output_tokens"`
}

func (u codexUsagePayload) tokenUsage() TokenUsage {
	return TokenUsage{
		InputTokens:           u.InputTokens,
		CachedInputTokens:     u.CachedInputTokens,
		CacheWriteInputTokens: u.CacheWriteInputTokens,
		OutputTokens:          u.OutputTokens,
		ReasoningOutputTokens: u.ReasoningOutputTokens,
	}
}

type codexStreamLine struct {
	Type    string            `json:"type"`
	Message string            `json:"message"`
	Usage   codexUsagePayload `json:"usage"`
	Error   struct {
		Message string `json:"message"`
	} `json:"error"`
	Item struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"item"`
}

// Generate runs a read-only, ephemeral Codex exec session. The CLI receives the
// prompt on stdin so large deck histories never hit command-line size limits.
func (p *CodexCLIProvider) Generate(ctx context.Context, model, prompt string, onDelta func(string)) (GenerationResult, error) {
	status := p.Status(ctx)
	if err := ctx.Err(); err != nil {
		return GenerationResult{}, err
	}
	if !status.Available {
		return GenerationResult{}, errors.New(status.Detail)
	}
	model = NormalizeModel(ProviderOpenAI, model)

	args := []string{
		"--search",
		"exec",
		"--json",
		"--ephemeral",
		"--skip-git-repo-check",
		"--ignore-user-config",
		"--ignore-rules",
		"--sandbox", "read-only",
	}
	if model != DefaultOpenAIModel {
		args = append(args, "--model", model)
	}
	args = append(args, "-")

	cmd := p.cli.command(ctx, status.CLIPath, args...)
	cmd.Dir = os.TempDir()
	cmd.Stdin = strings.NewReader(prompt)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return GenerationResult{}, fmt.Errorf("codex cli stdout: %w", err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return GenerationResult{}, fmt.Errorf("start codex cli: %w", err)
	}

	var result, streamed string
	var runErr error
	var usage TokenUsage
	emitText := func(text string) {
		if onDelta == nil || text == "" {
			return
		}
		if strings.HasPrefix(text, streamed) {
			onDelta(strings.TrimPrefix(text, streamed))
		} else if text != streamed {
			onDelta(text)
		}
		streamed = text
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), 8*1024*1024)
	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		var parsed codexStreamLine
		if json.Unmarshal(line, &parsed) != nil {
			continue
		}
		switch parsed.Type {
		case "item.updated":
			if parsed.Item.Type == "agent_message" {
				emitText(parsed.Item.Text)
			}
		case "item.completed":
			if parsed.Item.Type == "agent_message" {
				result = parsed.Item.Text
				emitText(result)
			}
		case "turn.completed":
			usage = parsed.Usage.tokenUsage()
		case "turn.failed":
			if parsed.Error.Message != "" {
				runErr = errors.New(parsed.Error.Message)
			}
		case "error":
			if parsed.Message != "" {
				runErr = errors.New(parsed.Message)
			}
		}
	}
	if scanErr := scanner.Err(); scanErr != nil && runErr == nil {
		runErr = fmt.Errorf("read codex cli output: %w", scanErr)
	}
	if err := cmd.Wait(); err != nil && runErr == nil {
		if ctx.Err() != nil {
			return GenerationResult{Usage: usage}, ctx.Err()
		}
		runErr = fmt.Errorf("codex cli failed: %s", commandFailure(err, stderr.Bytes()))
	}
	if runErr != nil {
		return GenerationResult{Usage: usage}, actionableGenerationError(ProviderOpenAI, runErr)
	}
	if strings.TrimSpace(result) == "" {
		return GenerationResult{Usage: usage}, fmt.Errorf("codex cli produced no result: %s", truncate(stderr.String(), 500))
	}
	return GenerationResult{Content: result, Usage: usage}, nil
}

func commandFailure(err error, output []byte) string {
	detail := truncate(string(output), 500)
	if detail == "" {
		return err.Error()
	}
	return err.Error() + ": " + detail
}

func commandSummary(err error, output []byte) string {
	detail := strings.TrimSpace(string(output))
	if newline := strings.IndexByte(detail, '\n'); newline >= 0 {
		detail = strings.TrimSpace(detail[:newline])
	}
	if detail == "" {
		return err.Error()
	}
	return truncate(detail, 300)
}
