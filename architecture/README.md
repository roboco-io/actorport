# ActorPort architecture diagrams

[Open the interactive explorer](https://actorport.roboco.io/architecture/) or browse the [editable diagrams and exports](../docs/architecture/files). The viewer reads a static manifest. It sends no commands to a runtime.

| View | Scope |
| --- | --- |
| [System](../docs/architecture/files/system.drawio), [deployment](../docs/architecture/files/aws.drawio), [runtime](../docs/architecture/files/runtime.drawio) | Released v0.1.0 |
| [Storage](../docs/architecture/files/data.drawio), [verification](../docs/architecture/files/audit.drawio) | Released v0.1.0 |
| [New command](../docs/architecture/files/sequence-0.drawio), [duplicate](../docs/architecture/files/sequence-1.drawio), [write conflict](../docs/architecture/files/sequence-2.drawio), [lost reply](../docs/architecture/files/sequence-3.drawio) | Selected v0.1.0 paths. Arrows omit incidental calls. |
| [Observability](../docs/architecture/files/observability.drawio), [security](../docs/architecture/files/security.drawio) | Development snapshot 7c8b561 |
| [Extensions](../docs/architecture/files/planned.drawio) | Proposed design only |

## Editing and regeneration

Open a .drawio file in diagrams.net or the VS Code Draw.io Integration extension. The editable diagrams use native draw.io shapes. PNG, SVG and PDF use embedded AWS service artwork. Both versions share the component labels and connections. Changes to a generated copy are overwritten on rebuild.

Update [maps.py](maps.py) for content and [build.py](build.py) for layout. Use Python 3.10+, librsvg with rsvg-convert, Arial or a compatible font and the [AWS Architecture Icons package](https://aws.amazon.com/architecture/icons/) from July 31, 2026. Supply the unmodified ZIP locally. The AWS artwork belongs to its respective owners.

From the repository root, with tag v0.1.0 and the referenced development commit available locally, run the following.

```sh
python3 -B architecture/build.py /path/to/Icon-package_07312026.zip
python3 architecture/check.py
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

Visit /architecture/ and check each scenario, component link and download menu at phone and desktop widths. Commit the generator, manifest and generated files together. Diagram builds are independent of the SDK and npm release.
