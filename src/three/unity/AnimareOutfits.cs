// Made by Animare (Export to Unity > Add physics setup). Exporting again replaces this file.
using System;
using UnityEngine;

/// <summary>Puts one outfit on the character and hides the others. From a script: outfits.Wear("Jacket").</summary>
[ExecuteAlways, DisallowMultipleComponent, AddComponentMenu("Animare/Animare Outfits")]
public class AnimareOutfits : MonoBehaviour
{
    [Serializable]
    public class Part { public Renderer renderer; public string[] outfits; }

    public string[] outfits = new string[0];
    [SerializeField] string worn;
    [HideInInspector] public Part[] parts = new Part[0];

    public string Worn => worn;

    void OnEnable() => Apply();

    /// <summary>False when the character has no outfit of that name.</summary>
    public bool Wear(string outfit)
    {
        if (Array.IndexOf(outfits, outfit) < 0) return false;
        worn = outfit;
        Apply();
        return true;
    }

    public void Apply()
    {
        foreach (var part in parts)
        {
            if (part.renderer == null) continue;
            bool on = Array.IndexOf(part.outfits, worn) >= 0;
            if (part.renderer.enabled != on) part.renderer.enabled = on;
        }
    }
}
