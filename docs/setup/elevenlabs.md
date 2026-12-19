# Connect ElevenLabs (cloud voice)

Optional. Eva speaks with the macOS voice by default. ElevenLabs gives a more natural voice.

**What is sent:** the text of Eva's replies, to be spoken. Your voice and microphone audio are never sent. Every spoken reply goes to ElevenLabs while it is connected.

**Cost:** ElevenLabs bills you. Eva counts it in the monthly total cap (`~/Eva/config/eva.json`).

## Steps

1. Create an account at [elevenlabs.io](https://elevenlabs.io), then create an API key in your profile settings.
2. In Eva: Settings > Connections > Voice (ElevenLabs) > **Connect**, and paste the key.
3. Choose a voice: Settings > Voice > **Change**. Play samples, then click **Use**.

If ElevenLabs fails, is slow (over 6 seconds) or the cap is reached, Eva speaks that reply with the macOS voice.
